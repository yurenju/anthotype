declare const __COMMIT__: string;
/** False on hosts without the Worker, see vite.config.ts. */
declare const __HAS_LIBRARY__: boolean;
/** False for `pnpm dev:cloud`, see vite.config.ts. */
declare const __HAS_OFFLINE__: boolean;

// Only exist in workers, and TypeScript cannot use the types of a page and of
// a worker together.
interface FileSystemSyncAccessHandle {
  write(data: BufferSource, options?: { at?: number }): number;
  getSize(): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
}
interface FileSystemFileHandle {
  createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle>;
}
