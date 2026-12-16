export interface ExplainerFiles {
  read(directory: string, file: string): Promise<string>
  write(directory: string, name: string, content: string): Promise<string>
}
