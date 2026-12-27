// Web/Electron stub: Skia native shaders and offscreen surfaces are bypassed when Platform.OS === 'web'.
export const ImageFormat = { JPEG: 0, PNG: 1, WEBP: 2 };
export const Skia = {
  RuntimeEffect: {
    Make: () => null,
  },
  Data: {
    fromBytes: () => null,
  },
  Image: {
    MakeImageFromEncoded: () => null,
  },
  Surface: {
    MakeOffscreen: () => null,
  },
  Paint: () => ({}),
  XYWHRect: (x: number, y: number, w: number, h: number) => ({ x, y, width: w, height: h }),
};
export const Canvas = () => null;
export const Fill = () => null;
export const ImageShader = () => null;
export const Shader = () => null;
export async function makeImageFromView() {
  return null;
}
