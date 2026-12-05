import jwt from "jsonwebtoken";

const token = process.env.JWT_TO_VERIFY;
const secret = process.env.JWT_SECRET;

if (!token || !secret) {
  throw new Error("Set JWT_TO_VERIFY and JWT_SECRET before running this scratch verifier.");
}

try {
  const decoded = jwt.verify(token, secret);
  console.log("Token is valid.");
} catch (e: any) {
  console.error("Failed to verify token:", e.message);
}
