# IHM CSV/Excel File Formatter

A web-based tool for formatting CSV and Excel files for use with CloudBeaver.

## Features

- Upload and parse `.csv` and `.xlsx` files
- Automatic header validation and correction
- Removes incomplete rows
- Export cleaned data as CSV
- Protection against CSV formula injection

## Development

### Prerequisites

- Node.js 22 LTS (or latest LTS)
- npm

### Setup

```bash
# Install dependencies
npm install

# Run development server
npm run dev
```

The app will be available at `http://localhost:3000`

### Build

```bash
# Build for production
npm run build

# Preview production build
npm run preview
```

## Docker

### Build the Docker image

```bash
docker build -t ihm-csv-excel .
```

### Run the container

```bash
docker run -p 3000:3000 ihm-csv-excel
```

### Using Docker Compose (optional)

Create a `docker-compose.yml` file:

```yaml
services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
```

Then run:

```bash
docker-compose up
```

## Security

- Cell values starting with `=`, `+`, `-`, or `@` are sanitized with a leading `'` to prevent CSV formula injection
- File size limited to 10MB
- Only `.csv` and `.xlsx` files are accepted
