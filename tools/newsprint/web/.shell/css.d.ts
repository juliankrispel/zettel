// esbuild's CSS bundling loader lets `import "./foo.css"` pull side-effect CSS into the built
// bundle (see web/build.mjs, which bundles `.shell/main.ts` with `bundle: true` and produces a
// matching `dist/bundle.css`). TypeScript has no bundler-CSS typing of its own; this ambient
// module declaration is the standard way to type a side-effect CSS import without touching any
// strict-mode setting.
declare module "*.css";
