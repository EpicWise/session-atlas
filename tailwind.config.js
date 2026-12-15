/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/render.js", "./src/client.js", "./src/help.js", "./src/floor.js"],
  theme: {
    extend: {
      colors: {
        // Brand palette.
        crail: { DEFAULT: "#C15F3C", 50: "#F6E7E0", 100: "#FBF2EE", 700: "#9E4A2D" },
        cloudy: { DEFAULT: "#B1ADA1" },
        pampas: { DEFAULT: "#F4F3EE", 50: "#F9F8F4" },
        // Neutrals derived from the palette for text and lines.
        ink: { DEFAULT: "#23211E", soft: "#4A4740" },
        muted: "#6E6A60",
        line: { DEFAULT: "#E4E1D8", soft: "#EFEDE6", dash: "#D9D5CB" },
      },
      fontFamily: {
        sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "sans-serif"],
        mono: ["'JetBrains Mono'", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
    },
  },
  plugins: [],
};
