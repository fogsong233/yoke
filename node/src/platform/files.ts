export interface PrivateFiles {
  makePrivate: (file: string) => void;
  writePrivateFile: (file: string, content: string) => void;
  restrictDirectory: (path: string) => void;
  read: (file: string, max: number) => Buffer;
}
