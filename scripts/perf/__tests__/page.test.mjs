// @vitest-environment node
import { createServer } from "node:http";
import { expect, it } from "vitest";

import { reachPort } from "../lib/page.mjs";

it("reaches a debugging port that is open and gives up soon on one that is not", async () => {
  const server = createServer((_request, response) => response.end("{}"));
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  await reachPort(port);

  await new Promise((done) => server.close(done).closeAllConnections());
  await expect(reachPort(port, 100)).rejects.toThrow("no answer: the page's debugging port");
});
