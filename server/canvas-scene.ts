import { z } from 'zod';

export const canvasBodyLimit = 8 * 1024 * 1024;
export const canvasElement = z
  .object({
    id: z.string().min(1).max(200),
    link: z
      .string()
      .max(2048)
      .nullable()
      .optional()
      .refine((value) => {
        if (!value) return true;
        try {
          return ['http:', 'https:', 'mailto:'].includes(
            new URL(value, 'https://trestl.invalid/').protocol,
          );
        } catch {
          return false;
        }
      }, 'Use a web, email, or relative link'),
    type: z.enum([
      'rectangle',
      'diamond',
      'ellipse',
      'line',
      'arrow',
      'text',
      'image',
      'freedraw',
      'frame',
      'magicframe',
      'selection',
    ]),
    x: z.number(),
    y: z.number(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  })
  .passthrough();
export const canvasFile = z
  .object({
    id: z.string().min(1).max(200),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml']),
    dataURL: z
      .string()
      .regex(/^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,[A-Za-z0-9+/=\r\n]+$/),
    created: z.number(),
    lastRetrieved: z.number().optional(),
    version: z.number().optional(),
  })
  .strict()
  .refine(
    (f) => f.dataURL.startsWith(`data:${f.mimeType};base64,`),
    'Image type does not match its data',
  );
export const canvasScene = z
  .object({
    elements: z
      .array(canvasElement)
      .max(20000)
      .refine(
        (elements) => new Set(elements.map((e) => e.id)).size === elements.length,
        'Duplicate element IDs',
      ),
    appState: z
      .object({
        viewBackgroundColor: z.string().max(100).optional(),
        gridSize: z.number().positive().nullable().optional(),
      })
      .strict(),
    files: z
      .record(z.string().max(200), canvasFile)
      .refine(
        (files) => Object.entries(files).every(([key, value]) => key === value.id),
        'Image IDs must match',
      ),
  })
  .strict()
  .refine(
    (scene) =>
      scene.elements.every(
        (e) =>
          e.type !== 'image' ||
          e.isDeleted ||
          (typeof e.fileId === 'string' && Object.hasOwn(scene.files, e.fileId)),
      ),
    'An image is missing its file',
  );
