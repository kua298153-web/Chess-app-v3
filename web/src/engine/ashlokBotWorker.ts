import { AshlokUciEngineSession } from './ashlokBotEngine.ts';

const ctx = self as unknown as {
  postMessage: (msg: string) => void;
  onmessage: ((ev: MessageEvent<string>) => void) | null;
};

const session = new AshlokUciEngineSession((line) => {
  ctx.postMessage(line);
});

ctx.onmessage = (ev: MessageEvent<string>) => {
  const data = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
  for (const line of data.split(/\r?\n/)) {
    if (line.trim()) {
      session.handleCommand(line);
    }
  }
};
