const codeExtensions = new Set(
  `cs csx fs fsx vb c cc cpp cxx h hh hpp hxx inl m mm swift java kt kts scala dart go rs zig
   ts tsx mts cts js jsx mjs cjs vue svelte html htm css scss sass less razor cshtml
   py pyi pyw rb php lua luau pl r jl ex exs erl hs clj groovy gradle sql proto graphql
   sh bash zsh fish ps1 psm1 cmd bat cmake shader shadergraph hlsl hlsli cg cginc glsl vert frag compute wgsl`.split(
    /\s+/,
  ),
)

export function isCodeFile(file: string): boolean {
  const name = file.split(/[\\/]/).pop()!.toLowerCase()
  const dot = name.lastIndexOf('.')
  return dot > 0 && codeExtensions.has(name.slice(dot + 1))
}
