import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { ReminderList, RemoteReminder } from "./types";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface BridgeStatus {
  running: boolean;
  authorized: boolean;
  authStatus: string;
  defaultListId: string;
  defaultListTitle: string;
  lastError: string | null;
}

export class RemindersBridge {
  private binaryPath: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private stopped = false;
  private restartAttempts = 0;

  public status: BridgeStatus = {
    running: false,
    authorized: false,
    authStatus: "notDetermined",
    defaultListId: "",
    defaultListTitle: "",
    lastError: null,
  };

  public onReady?: (status: BridgeStatus) => void;
  public onStoreChanged?: () => void;
  public onStatusChange?: (status: BridgeStatus) => void;

  constructor(pluginDirAbsolute: string) {
    this.binaryPath = path.join(pluginDirAbsolute, "reminders-helper");
  }

  start(): void {
    this.stopped = false;
    this.spawnHelper();
  }

  stop(): void {
    this.stopped = true;
    for (const [id, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new Error("Reminders bridge stopped"));
      this.pending.delete(id);
    }
    if (this.proc) {
      try {
        this.proc.stdin.end();
      } catch {
        // ignore
      }
      const p = this.proc;
      this.proc = null;
      setTimeout(() => {
        try {
          if (!p.killed) p.kill("SIGTERM");
        } catch {
          // ignore
        }
      }, 200);
    }
    this.status.running = false;
    this.onStatusChange?.(this.status);
  }

  private spawnHelper(): void {
    if (this.stopped) return;
    if (!fs.existsSync(this.binaryPath)) {
      this.status.running = false;
      this.status.lastError = `找不到原生助手程序: ${this.binaryPath}`;
      this.onStatusChange?.(this.status);
      return;
    }

    // iCloud Drive sync can occasionally clear +x permission on binaries
    try {
      const stat = fs.statSync(this.binaryPath);
      if ((stat.mode & 0o111) === 0) {
        fs.chmodSync(this.binaryPath, 0o755);
      }
    } catch (e) {
      console.warn("[AppleReminders] Failed to ensure executable bit:", e);
    }

    try {
      const child = spawn(this.binaryPath, [], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      this.proc = child;
      this.buffer = "";
      this.status.running = true;
      this.status.lastError = null;
      this.onStatusChange?.(this.status);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        const msg = chunk.trim();
        if (msg) {
          console.warn("[AppleReminders helper stderr]", msg);
        }
      });

      child.on("error", (err) => {
        this.status.running = false;
        this.status.lastError = err.message;
        this.onStatusChange?.(this.status);
      });

      child.on("exit", (code, signal) => {
        if (this.proc === child) {
          this.proc = null;
        }
        this.status.running = false;
        for (const [id, req] of this.pending) {
          clearTimeout(req.timer);
          req.reject(new Error(`Helper exited (${code ?? signal ?? "unknown"})`));
          this.pending.delete(id);
        }
        if (!this.stopped) {
          this.status.lastError = `助手进程异常退出 (${code ?? signal ?? "unknown"})`;
          this.onStatusChange?.(this.status);
          if (this.restartAttempts < 5) {
            this.restartAttempts++;
            const delay = Math.min(1000 * this.restartAttempts, 5000);
            setTimeout(() => this.spawnHelper(), delay);
          }
        }
      });
    } catch (err) {
      this.status.running = false;
      this.status.lastError = err instanceof Error ? err.message : String(err);
      this.onStatusChange?.(this.status);
    }
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk;
    let newlineIdx: number;
    while ((newlineIdx = this.buffer.indexOf("\n")) !== -1) {
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (!line) continue;

      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line);
      } catch {
        console.warn("[AppleReminders] Non-JSON helper output:", line);
        continue;
      }

      if (typeof msg.event === "string") {
        this.handleEvent(msg.event, msg);
      } else if (typeof msg.id === "number") {
        const req = this.pending.get(msg.id);
        if (req) {
          clearTimeout(req.timer);
          this.pending.delete(msg.id);
          if (msg.ok) {
            req.resolve(msg.result);
          } else {
            req.reject(new Error(typeof msg.error === "string" ? msg.error : "Unknown helper error"));
          }
        }
      }
    }
  }

  private handleEvent(event: string, data: Record<string, unknown>): void {
    if (event === "ready") {
      this.restartAttempts = 0;
      this.status.authorized = Boolean(data.authorized);
      this.status.authStatus = typeof data.authStatus === "string" ? data.authStatus : "unknown";
      this.status.defaultListId = typeof data.defaultListId === "string" ? data.defaultListId : "";
      this.status.defaultListTitle = typeof data.defaultListTitle === "string" ? data.defaultListTitle : "";
      this.status.lastError = typeof data.error === "string" ? data.error : null;
      this.onStatusChange?.(this.status);
      this.onReady?.(this.status);
    } else if (event === "storeChanged") {
      this.onStoreChanged?.();
    } else if (event === "log") {
      console.log("[AppleReminders helper]", data.level, data.message);
    }
  }

  private request<T>(cmd: string, payload: Record<string, unknown> = {}, timeoutMs = 10000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) {
        this.spawnHelper();
        if (!this.proc || !this.proc.stdin.writable) {
          reject(new Error("Apple Reminders 助手未运行"));
          return;
        }
      }

      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`命令超时: ${cmd}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });

      const line = JSON.stringify({ id, cmd, payload }) + "\n";
      this.proc.stdin.write(line, "utf8", (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  async ping(): Promise<{
    authorized: boolean;
    authStatus: string;
    defaultListId?: string;
    defaultListTitle?: string;
  }> {
    const res = await this.request<{
      authorized: boolean;
      authStatus: string;
      defaultListId?: string;
      defaultListTitle?: string;
    }>("ping");
    this.status.authorized = res.authorized;
    this.status.authStatus = res.authStatus;
    if (res.defaultListId) this.status.defaultListId = res.defaultListId;
    if (res.defaultListTitle) this.status.defaultListTitle = res.defaultListTitle;
    this.onStatusChange?.(this.status);
    return res;
  }

  async refresh(): Promise<void> {
    await this.request("refresh");
  }

  async getLists(): Promise<ReminderList[]> {
    const res = await this.request<{ lists: ReminderList[] }>("lists");
    return res.lists ?? [];
  }

  async createReminder(payload: {
    title: string;
    listId?: string;
    notes?: string;
    remindAt?: string | null;
    remindHasTime?: boolean;
    completed?: boolean;
    completionDate?: string | null;
  }): Promise<RemoteReminder> {
    return this.request<RemoteReminder>("create", payload);
  }

  async updateReminder(payload: {
    externalId: string;
    calendarItemId?: string;
    title?: string;
    listId?: string;
    notes?: string;
    updateNotes?: boolean;
    remindAt?: string | null;
    remindHasTime?: boolean;
    completed?: boolean;
    completionDate?: string | null;
  }): Promise<RemoteReminder> {
    return this.request<RemoteReminder>("update", payload);
  }

  async deleteReminder(externalId: string, calendarItemId?: string): Promise<void> {
    await this.request("delete", { externalId, calendarItemId });
  }

  async fetchByIds(
    items: Array<{ shortId: string; externalId: string; calendarItemId: string }>
  ): Promise<{ found: Record<string, RemoteReminder>; missing: string[] }> {
    return this.request("fetchByIds", { items });
  }
}
