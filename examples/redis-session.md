# Proposal: Migrate Session Storage from In-Memory Map to Redis

## Current State

Our Node.js API (10K RPS) stores user sessions in an in-memory `Map<string, Session>`.
Sessions are lost on every deploy/restart, forcing users to re-login.

## Proposed Change

Replace the in-memory map with Redis:

- Use `ioredis` client with connection pooling (max 10 connections)
- Sessions stored as JSON strings, keyed by `session:{sessionId}`
- TTL of 30 minutes per session
- No fallback mechanism — Redis is the single source of truth

## Why

- Sessions survive restarts and deploys
- Horizontal scaling: multiple API instances share the same session store
- Redis TTL handles expiration automatically (no manual cleanup cron)

## Trade-offs Acknowledged

- Adds Redis as an infrastructure dependency
- Network round-trip on every authenticated request (~0.5ms)
