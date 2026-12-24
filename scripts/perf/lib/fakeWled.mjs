// A WLED device that is this computer: it answers what the app asks, counts what it is sent and
// shows nothing. The app takes no loopback address, so it listens on one of the computer's own;
// what is sent there never reaches the network.

import dgram from "node:dgram";
import { once } from "node:events";
import http from "node:http";
import os from "node:os";

const DDP_PORT = 4048;

export function ownAddresses(interfaces = os.networkInterfaces()) {
  return Object.values(interfaces)
    .flat()
    .filter(({ family, internal, address }) => family === "IPv4" && !internal && !address.startsWith("169.254."))
    .map(({ address }) => address);
}

export async function startFakeWled(leds, { httpPort = 80, ddpPort = DDP_PORT, address = ownAddresses()[0] } = {}) {
  if (address === undefined) throw new Error("this computer has no address of its own for the strip that is not there");
  let packets = 0;
  const info = JSON.stringify({ name: "Bench", ver: "0.15.0", mac: "02000000beac", udpport: 21324, live: true, leds: { count: leds } });
  const web = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(info);
  });
  const lights = dgram.createSocket("udp4");
  lights.on("message", () => {
    packets += 1;
  });
  web.listen(httpPort, address);
  await once(web, "listening");
  lights.bind(ddpPort, address);
  try {
    await once(lights, "listening");
  } catch (error) {
    web.close();
    throw error;
  }
  return {
    address,
    ddpPort: lights.address().port,
    httpPort: web.address().port,
    packets: () => packets,
    async stop() {
      web.closeAllConnections();
      await Promise.all([new Promise((done) => web.close(done)), new Promise((done) => lights.close(done))]);
    },
  };
}
