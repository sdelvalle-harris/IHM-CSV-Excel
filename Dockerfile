# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

# Copy package files
COPY package.json ./

# Install dependencies
RUN npm install --force

# Copy source files
COPY . .

# Build the application
RUN npm run build

# Production stage
FROM node:22-alpine

WORKDIR /app

# Create non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nodejs -u 1001

# Copy package files
COPY package.json ./

# Install production dependencies only
RUN npm install --force

# Copy built assets from builder stage
COPY --from=builder /app/dist ./dist

# Install serve globally and fix permissions
RUN npm install -g serve && \
    chown -R nodejs:nodejs /app

# Switch to non-root user
USER nodejs

# Expose port
EXPOSE 3070

# Set environment to production
ENV NODE_ENV=production

# Run the app with a simple static file server
CMD ["serve", "-s", "dist", "-l", "3070"]
