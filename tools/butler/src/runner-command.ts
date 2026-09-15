import { basename, isAbsolute } from "node:path";

/** A person-supplied command name, resolved by their shell; never a shell expression. */
export interface RunnerCommand { readonly name: string; readonly shell: string }
const SHELL_COMMANDS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd", "eval", "source", "exec", "command", "builtin"]);
export const validRunnerCommand = (value: unknown): value is RunnerCommand => {
  if (value === null || typeof value !== "object") return false;
  const { name, shell } = value as Record<string, unknown>;
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_.+-]*$/.test(name) && !SHELL_COMMANDS.has(name.toLowerCase())
    && typeof shell === "string" && isAbsolute(shell) && ["zsh", "bash"].includes(basename(shell));
};

export const commandArgv = (command: RunnerCommand, args: readonly string[]): string[] => {
  if (!validRunnerCommand(command)) throw new Error("Use a single command name with a zsh or bash login shell.");
  // Only the validated name enters shell source. Prompts and session IDs stay positional data.
  return [command.shell, "-lic", `set +m\n${command.name} "$@"`, "colophon-agent", ...args];
};
