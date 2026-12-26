/** Terminal prompts for the members command, including one that hides what is typed. */
import { createInterface } from 'node:readline/promises';
import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';
import { FamilyLoginConfigError } from './family-members.js';

export interface Terminal {
  /** False when input is piped; passwords are then refused. */
  readonly interactive: boolean;
  ask(label: string): Promise<string>;
  askHidden(label: string): Promise<string>;
  print(text: string): void;
}

export type TerminalInput = Readable & {
  readonly isTTY?: boolean;
  setRawMode?(enabled: boolean): unknown;
};

const cancelled = (): FamilyLoginConfigError => new FamilyLoginConfigError('已取消，沒有寫入任何變更。');

/** Raw mode turns echo off, so the keys are interpreted here instead of by the terminal. */
const readHiddenLine = (input: TerminalInput): Promise<string> => new Promise((resolve, reject) => {
  const decoder = new StringDecoder('utf8');
  let typed: string[] = [];
  // Arrow keys and bracketed paste arrive as ESC [ ... letter, not as text.
  let escape: 'none' | 'started' | 'sequence' = 'none';
  const finish = (settle: () => void): void => {
    input.off('data', onData);
    input.off('end', onEnd);
    input.setRawMode?.(false);
    input.pause();
    settle();
  };
  const onEnd = (): void => finish(() => reject(cancelled()));
  const onData = (chunk: Buffer): void => {
    for (const key of decoder.write(chunk)) {
      if (escape === 'sequence') {
        if (/[A-Za-z~]/.test(key)) escape = 'none';
        continue;
      }
      if (escape === 'started' && key === '[') {
        escape = 'sequence';
        continue;
      }
      escape = key === '\u001b' ? 'started' : 'none';
      if (key === '\r' || key === '\n') {
        finish(() => resolve(typed.join('')));
        return;
      }
      if (key === '\u0003' || key === '\u0004') {
        finish(() => reject(cancelled()));
        return;
      }
      if (key === '\u007f' || key === '\b') typed = typed.slice(0, -1);
      else if (key === '\u0015') typed = [];
      else if (!/\p{Cc}/u.test(key)) typed.push(key);
    }
  };
  input.setRawMode?.(true);
  input.on('data', onData);
  input.once('end', onEnd);
  input.resume();
});

export const createProcessTerminal = (
  input: TerminalInput = process.stdin,
  output: Writable = process.stdout,
): Terminal => ({
  interactive: input.isTTY === true && typeof input.setRawMode === 'function',
  async ask(label) {
    const prompt = createInterface({ input, output });
    const abort = new AbortController();
    prompt.once('close', () => abort.abort());
    try {
      return await prompt.question(label, { signal: abort.signal });
    } catch {
      throw cancelled();
    } finally {
      prompt.close();
    }
  },
  async askHidden(label) {
    output.write(label);
    try {
      return await readHiddenLine(input);
    } finally {
      output.write('\n');
    }
  },
  print: text => { output.write(`${text}\n`); },
});
