// The page of a running build, over WebView2's own debugging port. Only what no saved setting can
// bring about is done here; the connection is closed before anything is measured.

const WAIT = 30_000;

/** The port answers within a second of the page's start, or never. */
const PORT_WAIT = 5_000;

async function retry(what, attempt, wait = WAIT) {
  const until = Date.now() + wait;
  for (;;) {
    const answer = await attempt().catch(() => null);
    if (answer !== null) return answer;
    if (Date.now() > until) throw new Error(`no answer: ${what}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

/** Runs `expression` in one page and gives back what it resolves to. */
async function evaluate({ webSocketDebuggerUrl }, expression) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  try {
    return await new Promise((resolve, reject) => {
      const late = setTimeout(() => reject(new Error("the page did not answer")), WAIT);
      socket.onerror = () => {
        clearTimeout(late);
        reject(new Error("the page's debugging port refused"));
      };
      socket.onopen = () => {
        const params = { expression, awaitPromise: true, returnByValue: true };
        socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params }));
      };
      socket.onmessage = ({ data }) => {
        const { id, result, error } = JSON.parse(data);
        if (id !== 1) return;
        clearTimeout(late);
        const refusal = error?.message ?? result.exceptionDetails?.text;
        if (refusal === undefined) resolve(result.result.value);
        else reject(new Error(`the page refused: ${refusal}`));
      };
    });
  } finally {
    socket.close();
  }
}

/** Fails soon where the debugging port did not open, which no later wait would change. */
export async function reachPort(port, wait = PORT_WAIT) {
  await retry("the page's debugging port", async () => (await fetch(`http://127.0.0.1:${port}/json/version`)).ok || null, wait);
}

/** Every window loads the same document, so one is known by its label alone, or by how that starts. */
async function pageOf(port, window) {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  for (const page of pages.filter(({ type }) => type === "page")) {
    const label = await evaluate(page, "window.__TAURI_INTERNALS__?.metadata.currentWindow.label").catch(() => null);
    if (label?.startsWith(window)) return page;
  }
  return null;
}

/** Whether the main window's page has a `selector` within the usual wait. */
export async function finds(port, selector) {
  const page = await retry("the main window's page", () => pageOf(port, "main"));
  const found = () => evaluate(page, `document.querySelector(${JSON.stringify(selector)}) !== null || null`);
  return retry(selector, found).catch(() => false);
}

/** Presses the button `selector` names. */
export async function press(port, selector) {
  if (!(await finds(port, selector))) throw new Error(`the page has no ${selector}`);
  const page = await retry("the main window's page", () => pageOf(port, "main"));
  await evaluate(page, `document.querySelector(${JSON.stringify(selector)}).click()`);
}

/** Calls a command of the app as `window` does, and gives back the answer. */
export async function invoke(port, command, args = {}, window = "main") {
  const page = await retry(`the page of ${window}`, () => pageOf(port, window));
  return evaluate(page, `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, ${JSON.stringify(args)})`);
}
