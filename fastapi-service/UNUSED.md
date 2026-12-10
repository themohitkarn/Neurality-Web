# UNUSED / DEPRECATED SERVICE

This `fastapi-service` folder (`neurality-events`) is **UNUSED** in production and local development.

- Neither `frontend/`, `backend/`, nor `realtime-server/` calls this service over HTTP, WebSocket, or Kafka.
- Do **not** deploy `fastapi-service` or provision Kafka/Zookeeper for Neurality.
- The active runtime stack consists solely of:
  1. `backend/` (Flask REST API)
  2. `realtime-server/` (Node.js Socket.IO + BullMQ + Prisma)
  3. `frontend/` (React + Vite + Vercel)
