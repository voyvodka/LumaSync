/** A picture's file name without its folders, a Windows path's included, and without its extension. */
export const imageLabel = (path: string): string => path.replace(/^.*[\\/]|\.[^.]*$/g, "") || "Image";
