#!/usr/bin/env node
import { loadConfig } from "./config.ts";
import { createRadarServer } from "./server.ts";

const config = loadConfig();
const server = createRadarServer({ config });

server.listen(config.port, config.host, () => {
  process.stdout.write(
    JSON.stringify({
      event: "server_started",
      service: "web3-bounty-radar",
      url: `http://${config.host}:${config.port}`,
      payTo: config.payTo,
      network: config.network,
      asset: config.asset
    }) + "\n"
  );
});

function shutdown(signal: string): void {
  process.stdout.write(JSON.stringify({ event: "server_stopping", signal }) + "\n");
  server.close(() => process.exit(0));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
