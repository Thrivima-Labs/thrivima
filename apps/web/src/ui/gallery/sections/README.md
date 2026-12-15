Gallery sections: one `<area>.tsx` per design-system area. Each module exports
`export const title = "Buttons"`, optionally `export const order = 20`, and a
default component rendering every variant and state (default, hover, focus-visible,
pressed, disabled, error). Open the gallery at `#/__ui` (dev server only);
`#/__ui?section=<file name>` shows one section.
