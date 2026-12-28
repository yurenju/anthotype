/** Lets the browser download what is at this address. */
export function download(url: string, name: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Puts a file into the downloads of the browser. */
export function saveFile(file: File): void {
  const url = URL.createObjectURL(file);
  download(url, file.name);
  // The browser reads it a little later.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Whether the system has a menu that takes this file. */
export const canShare = (file: File): boolean => navigator.canShare?.({ files: [file] }) ?? false;

/** Only works right after a press. */
export const shareFile = (file: File): Promise<void> => navigator.share({ files: [file] });
