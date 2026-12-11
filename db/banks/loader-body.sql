main_block: BEGIN
  DECLARE v_lock INT DEFAULT 0;
  DECLARE v_count INT DEFAULT 0;
  DECLARE v_current INT DEFAULT 0;
  DECLARE v_bad INT DEFAULT 0;
  DECLARE v_rows INT DEFAULT 0;
  DECLARE v_unique INT DEFAULT 0;
  DECLARE v_ym INT DEFAULT 0;
  DECLARE v_committed BOOLEAN DEFAULT FALSE;
  DECLARE v_started BOOLEAN DEFAULT FALSE;
  DECLARE v_expected_amount DECIMAL(38,4);
  DECLARE v_actual_amount DECIMAL(38,4);
  DECLARE v_error VARCHAR(255) DEFAULT 'Load failed; the transaction was rolled back. Contact support.';
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    IF v_started THEN ROLLBACK; END IF;
    DROP TEMPORARY TABLE IF EXISTS temp_wsfs_parsed;
    IF v_lock = 1 THEN DO RELEASE_LOCK('banks.wsfs.workflow'); END IF;
    IF v_committed THEN
      SET v_error = 'The load completed, but confirmation failed. Check current records before retrying.';
    END IF;
    SELECT v_error AS message;
  END;

  SELECT GET_LOCK('banks.wsfs.workflow', 10) INTO v_lock;
  IF v_lock IS NULL OR v_lock <> 1 THEN
    SET v_error = 'Another bank operation is running. Wait and try again.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Bank workflow lock unavailable';
  END IF;

  -- A unique index is required for the archive boundary, including against
  -- writers that do not participate in the named lock. Practice currently lacks it.
  SELECT COUNT(*) INTO v_unique FROM (
    SELECT INDEX_NAME FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'current_bank_run'
    GROUP BY INDEX_NAME
    HAVING MAX(NON_UNIQUE) = 0 AND COUNT(*) = 1 AND MAX(COLUMN_NAME = 'run_ym') = 1
  ) unique_month;
  IF v_unique = 0 THEN
    SET v_error = 'The archive-month safety index is missing. Contact support.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Required unique index missing';
  END IF;

  DROP TEMPORARY TABLE IF EXISTS temp_wsfs_parsed;
  CREATE TEMPORARY TABLE temp_wsfs_parsed (
    Date_deposit VARCHAR(255), Name_bank VARCHAR(255), Deposit VARCHAR(255),
    IDNumber VARCHAR(255), entry_description VARCHAR(255),
    ssn_9 VARCHAR(9), src_3 VARCHAR(3), parsed_date DATE NULL
  ) ENGINE=InnoDB;

  -- The full scans deliberately use locking reads, including the empty range.
  -- Repeatable-read gap locking was verified separately in disposable test tables.
  SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
  START TRANSACTION;
  SET v_started = TRUE;
  SELECT COUNT(*) INTO v_count FROM banks.banks_staging FOR UPDATE;
  SELECT COUNT(*) INTO v_current FROM banks.current_bank FOR UPDATE;
  IF v_count = 0 THEN
    SET v_error = 'The staging table is empty. Nothing was loaded.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Empty staging';
  END IF;
  IF v_current <> 0 THEN
    SET v_error = 'A bank file is already awaiting archive. Nothing was loaded.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Current data exists';
  END IF;

  INSERT INTO temp_wsfs_parsed (Date_deposit,Name_bank,Deposit,IDNumber,entry_description,ssn_9,src_3)
  SELECT s.`Batch Effective Entry Date`, s.`Detail Receiver Name`, s.`Amount`,
         s.`ID Number`, s.`Entry Description`,
         REGEXP_SUBSTR(TRIM(s.`ID Number`), '^[0-9]{9}'),
         REGEXP_SUBSTR(SUBSTRING(TRIM(s.`ID Number`), 10), '[A-Za-z]{3}')
  FROM banks.banks_staging s;
  IF ROW_COUNT() <> v_count THEN
    SET v_error = 'The staging count changed. Nothing was loaded.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Staging count mismatch';
  END IF;

  SELECT COUNT(*) INTO v_bad FROM temp_wsfs_parsed WHERE TRIM(COALESCE(Name_bank, '')) = '';
  IF v_bad <> 0 THEN
    SET v_error = 'One or more deposit names are missing. Staging was retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing receiver';
  END IF;

  -- Retain the existing loader's accepted formats; raw US short dates must
  -- pass through the cleaner first. SQL parse errors roll back the load.
  UPDATE temp_wsfs_parsed p SET parsed_date = DATE(CASE
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{8}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%Y%m%d')
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{6}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%y%m%d')
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%Y-%m-%d %H:%i:%s')
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%Y-%m-%d')
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%m/%d/%Y %H:%i:%s')
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%m/%d/%Y')
    WHEN TRIM(p.Date_deposit) REGEXP '^[0-9]{2}-[0-9]{2}-[0-9]{4}$' THEN STR_TO_DATE(TRIM(p.Date_deposit), '%m-%d-%Y')
    ELSE NULL END);
  SELECT COUNT(*) INTO v_bad FROM temp_wsfs_parsed WHERE parsed_date IS NULL OR YEAR(parsed_date) < 1900;
  IF v_bad <> 0 THEN
    SET v_error = 'One or more deposit dates could not be read. Staging was retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid date';
  END IF;
  SELECT COUNT(*) INTO v_bad FROM temp_wsfs_parsed WHERE YEAR(parsed_date) > YEAR(CURDATE());
  IF v_bad <> 0 THEN
    SET v_error = 'A deposit date is in a future year that cannot yet be archived. Staging was retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Future year';
  END IF;
  SELECT COUNT(DISTINCT DATE_FORMAT(parsed_date, '%Y%m')) INTO v_bad FROM temp_wsfs_parsed;
  IF v_bad <> 1 THEN
    SET v_error = 'The staged deposits span more than one month. Staging was retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Multiple months';
  END IF;
  SELECT YEAR(MIN(parsed_date)) * 100 + MONTH(MIN(parsed_date)) INTO v_ym FROM temp_wsfs_parsed;
  SELECT COUNT(*) INTO v_bad FROM banks.current_bank_run WHERE run_ym = v_ym FOR UPDATE;
  IF v_bad <> 0 THEN
    SET v_error = 'This month is already archived. Staging was retained; contact support before retrying.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Month already archived';
  END IF;

  SELECT COUNT(*) INTO v_bad FROM temp_wsfs_parsed p
  WHERE p.ssn_9 IS NULL OR p.src_3 IS NULL OR
    EXISTS (SELECT 1 FROM ihm_core.ihm_master m
     WHERE REGEXP_REPLACE(COALESCE(m.SocSecNbr, ''), '[^0-9]', '') = p.ssn_9
       AND m.FAMILYCODE IS NULL) OR
    (SELECT COUNT(*) FROM ihm_core.ihm_master m
     WHERE REGEXP_REPLACE(COALESCE(m.SocSecNbr, ''), '[^0-9]', '') = p.ssn_9
       AND m.FAMILYCODE IS NOT NULL) <> 1;
  IF v_bad <> 0 THEN
    SET v_error = 'One or more identifiers do not have exactly one matching master record. Staging was retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid or ambiguous identifier';
  END IF;
  SELECT COUNT(*) INTO v_bad FROM temp_wsfs_parsed p
  WHERE TRIM(COALESCE(p.Deposit, '')) NOT REGEXP '^-?[$]?([0-9]+|[0-9]{1,3}(,[0-9]{3})+)([.][0-9]{1,4})?$'
     OR LENGTH(TRIM(LEADING '0' FROM SUBSTRING_INDEX(REPLACE(REPLACE(REPLACE(TRIM(p.Deposit), ',', ''), '$', ''), '-', ''), '.', 1))) > 15;
  IF v_bad <> 0 THEN
    SET v_error = 'One or more deposit amounts could not be read. Staging was retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid amount';
  END IF;

  -- The target is DOUBLE. Reject any value changed at four decimal places.
  SELECT COUNT(*) INTO v_bad FROM temp_wsfs_parsed p
  WHERE CAST(CAST(CAST(REPLACE(REPLACE(TRIM(p.Deposit), ',', ''), '$', '') AS DECIMAL(19,4)) AS DOUBLE) AS DECIMAL(19,4))
        <> CAST(REPLACE(REPLACE(TRIM(p.Deposit), ',', ''), '$', '') AS DECIMAL(19,4));
  IF v_bad <> 0 THEN
    SET v_error = 'A deposit amount cannot be stored without changing it. Staging was retained; contact support.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Amount loses precision';
  END IF;
  SELECT SUM(CAST(REPLACE(REPLACE(TRIM(Deposit), ',', ''), '$', '') AS DECIMAL(19,4)))
    INTO v_expected_amount FROM temp_wsfs_parsed;

  INSERT INTO banks.current_bank (Date_deposit,Name_bank,Deposit,Source,socsecnum,FAMILYCODE)
  SELECT p.parsed_date, NULLIF(TRIM(LEFT(p.Name_bank, 255)), ''),
         CAST(REPLACE(REPLACE(TRIM(p.Deposit), ',', ''), '$', '') AS DECIMAL(19,4)),
         UPPER(p.src_3), p.ssn_9, m.FAMILYCODE
  FROM temp_wsfs_parsed p JOIN ihm_core.ihm_master m
    ON REGEXP_REPLACE(COALESCE(m.SocSecNbr, ''), '[^0-9]', '') = p.ssn_9 AND m.FAMILYCODE IS NOT NULL;
  SET v_rows = ROW_COUNT();
  IF v_rows <> v_count THEN
    SET v_error = 'The loaded record count did not match staging. Nothing was loaded.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Loaded count mismatch';
  END IF;
  SELECT SUM(CAST(Deposit AS DECIMAL(19,4))) INTO v_actual_amount FROM banks.current_bank;
  IF v_actual_amount IS NULL OR v_actual_amount <> v_expected_amount THEN
    SET v_error = 'The loaded amount did not match staging. Nothing was loaded.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Loaded amount mismatch';
  END IF;
  INSERT INTO banks.current_bank_load_audit (loaded_by,row_count,reject_count,note)
  VALUES (p_user,v_rows,0,'banks_staging -> current_bank (transactional candidate)');
  DELETE FROM banks.banks_staging;
  IF ROW_COUNT() <> v_count THEN
    SET v_error = 'The staging count changed. Nothing was loaded.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Delete count mismatch';
  END IF;
  COMMIT;
  SET v_committed = TRUE;
  SET v_started = FALSE;
  DROP TEMPORARY TABLE temp_wsfs_parsed;
  DO RELEASE_LOCK('banks.wsfs.workflow');
  SET v_lock = 0;
  SELECT CONCAT('Loaded ', v_rows, ' rows. Staging cleared successfully.') AS message;
END
