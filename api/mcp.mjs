import { getServerlessMcpApp } from "../apps/mcp/dist/serverless.js";

export default function handler(req, res) {
  const app = getServerlessMcpApp();
  return app(req, res);
}
