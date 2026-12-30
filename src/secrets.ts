import type { App } from "obsidian";

interface SecretStorageLike {
  getSecret(name: string): string | null;
  setSecret(name: string, value: string): void;
  deleteSecret?(name: string): void;
}

export class SecretStore {
  private readonly storage: SecretStorageLike | null;

  constructor(app: App) {
    this.storage = (app as App & { secretStorage?: SecretStorageLike }).secretStorage ?? null;
  }

  get available(): boolean {
    return this.storage !== null;
  }

  get(name: string): string | null {
    return this.storage?.getSecret(name) ?? null;
  }

  set(name: string, value: string): void {
    if (!this.storage) throw new Error("当前 Obsidian 版本没有 SecretStorage，无法安全保存 API key。");
    this.storage.setSecret(name, value);
  }

  delete(name: string): void {
    this.storage?.deleteSecret?.(name);
  }
}
