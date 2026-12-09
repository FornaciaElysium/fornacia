declare module "virtual:contract-source" {
  const files: { path: string; code: string; lines: number; sha256: string }[];
  export default files;
}
