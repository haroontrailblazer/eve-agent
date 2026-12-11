export const LOCAL_MODELS = [
  {
    tag: "gemma4:e4b",
    label: "Gemma 4 E4B",
    use: "Posts and threads",
    download: "About 7 GB",
    ramGb: 8,
    diskGb: 8,
    isDefault: true,
  },
  {
    tag: "gemma4:12b",
    label: "Gemma 4 12B",
    use: "Long posts, UGC and reel scripts",
    download: "About 8 GB",
    ramGb: 16,
    diskGb: 10,
    isDefault: false,
  },
] as const satisfies readonly {
  tag: string;
  label: string;
  use: string;
  download: string;
  ramGb: number;
  diskGb: number;
  isDefault: boolean;
}[];
