main_block: BEGIN
  DECLARE v_lock INT DEFAULT 0;
  DECLARE v_count INT DEFAULT 0;
  DECLARE v_bad INT DEFAULT 0;
  DECLARE v_rows INT DEFAULT 0;
  DECLARE v_unique INT DEFAULT 0;
  DECLARE v_ym INT;
  DECLARE v_run_id INT UNSIGNED;
  DECLARE v_asof DATE;
  DECLARE v_committed BOOLEAN DEFAULT FALSE;
  DECLARE v_started BOOLEAN DEFAULT FALSE;
  DECLARE v_expected_amount DECIMAL(38,4);
  DECLARE v_actual_amount DECIMAL(38,4);
  DECLARE v_error VARCHAR(255) DEFAULT 'Archive failed; the transaction was rolled back. Contact support.';
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    IF v_started THEN ROLLBACK; END IF;
    IF v_lock = 1 THEN DO RELEASE_LOCK('banks.wsfs.workflow'); END IF;
    IF v_committed THEN
      SET v_error = 'The archive completed, but confirmation failed. Check the archive before retrying.';
    END IF;
    SELECT v_error AS message;
  END;

  SELECT GET_LOCK('banks.wsfs.workflow', 10) INTO v_lock;
  IF v_lock IS NULL OR v_lock <> 1 THEN
    SET v_error = 'Another bank operation is running. Wait and try again.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Bank workflow lock unavailable';
  END IF;
  IF p_year IS NULL OR p_year < 1900 OR p_year > YEAR(CURDATE()) OR
     p_month IS NULL OR p_month < 1 OR p_month > 12 THEN
    SET v_error = 'Choose a valid archive month and year. Nothing was archived.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid archive month';
  END IF;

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
  SET v_ym = p_year * 100 + p_month;
  SET v_asof = LAST_DAY(STR_TO_DATE(CONCAT(p_year, '-', LPAD(p_month, 2, '0'), '-01'), '%Y-%m-%d'));

  SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
  START TRANSACTION;
  SET v_started = TRUE;
  SELECT COUNT(*) INTO v_count FROM banks.current_bank FOR UPDATE;
  SELECT COUNT(*) INTO v_bad FROM banks.current_bank_run WHERE run_ym = v_ym FOR UPDATE;
  IF v_count = 0 THEN
    SET v_error = 'No bank records are waiting to be archived.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'No current bank rows';
  END IF;
  IF v_bad <> 0 THEN
    SET v_error = 'This month is already archived. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Duplicate archive month';
  END IF;
  SELECT COUNT(*) INTO v_bad FROM banks.current_bank
  WHERE Date_deposit IS NULL OR YEAR(Date_deposit) <> p_year OR MONTH(Date_deposit) <> p_month;
  IF v_bad <> 0 THEN
    SET v_error = 'One or more deposit dates do not match the selected month. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid archive dates';
  END IF;
  SELECT COUNT(*) INTO v_bad FROM banks.current_bank WHERE Deposit IS NULL;
  IF v_bad <> 0 THEN
    SET v_error = 'One or more deposit amounts are missing. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing amount';
  END IF;
  SELECT COUNT(*) INTO v_bad FROM banks.current_bank
  WHERE TRIM(COALESCE(Name_bank, '')) = '' OR TRIM(COALESCE(socsecnum, '')) = ''
     OR TRIM(COALESCE(Source, '')) = '' OR FAMILYCODE IS NULL;
  IF v_bad <> 0 THEN
    SET v_error = 'One or more deposit details are missing. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Missing deposit details';
  END IF;
  SELECT SUM(CAST(Deposit AS DECIMAL(19,4))) INTO v_expected_amount FROM banks.current_bank;

  INSERT INTO banks.current_bank_run (run_asof_date,run_user,run_timestamp)
  VALUES (v_asof,p_user,NOW());
  SET v_run_id = LAST_INSERT_ID();
  INSERT INTO banks.current_bank_history (run_id,asof_date,ym,ID,Date_deposit,Name_bank,Deposit,Source,socsecnum,FAMILYCODE)
  SELECT v_run_id,v_asof,v_ym,c.ID,c.Date_deposit,c.Name_bank,c.Deposit,c.Source,c.socsecnum,c.FAMILYCODE
  FROM banks.current_bank c;
  SET v_rows = ROW_COUNT();
  IF v_rows <> v_count THEN
    SET v_error = 'The archive record count did not match. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Archive count mismatch';
  END IF;
  SELECT SUM(CAST(Deposit AS DECIMAL(19,4))) INTO v_actual_amount
    FROM banks.current_bank_history WHERE run_id = v_run_id;
  IF v_actual_amount IS NULL OR v_actual_amount <> v_expected_amount THEN
    SET v_error = 'The archive amount did not match. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Archive amount mismatch';
  END IF;
  DELETE FROM banks.current_bank;
  IF ROW_COUNT() <> v_count THEN
    SET v_error = 'The archive record count changed. Current records were retained.';
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Current delete count mismatch';
  END IF;
  COMMIT;
  SET v_committed = TRUE;
  SET v_started = FALSE;
  DO RELEASE_LOCK('banks.wsfs.workflow');
  SET v_lock = 0;
  SELECT CONCAT('Archive OK for ', v_ym, '. ', v_rows, ' rows archived. current_bank cleared. (run_id ', v_run_id, ')') AS message;
END
