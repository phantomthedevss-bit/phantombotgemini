// api/dashboard.js — Vercel entry point for the protected PHANTOM dashboard.
import { handleDashboard } from "../src/dashboard.js";

export default async function handler(req, res) {
  return handleDashboard(req, res);
}
