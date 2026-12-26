import { getServerlessApiApp } from "../apps/api/dist/serverless.js";

export default function handler(req, res) {
  const app = getServerlessApiApp();
  return app(req, res);
}
