// Set this before importing server modules so tests never initialize Redis or BullMQ.
process.env.NODE_ENV = "test";
