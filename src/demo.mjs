import { build } from "esbuild";
import fs from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
export async function demo(js, render) {
  const entry = fileURLToPath(new URL("./client.js", import.meta.url));
  const out = await build({
    stdin: {
      contents:
        "import * as app from " +
        JSON.stringify(js) +
        "; import {mount} from " +
        JSON.stringify(entry) +
        "; mount(app)",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    minify: true,
    platform: "browser",
  });
  const html = js.replace(/\.js$/, ".html");
  const page = fs.readFileSync(new URL("./demo.html", import.meta.url), "utf8");
  fs.writeFileSync(
    html,
    page +
      "<script>" +
      out.outputFiles[0].text.replaceAll("</script", "<\\/script") +
      "</script>",
  );
  console.log(html);
  if (render) {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM,
    });
    try {
      const p = await browser.newPage({
        viewport: { width: 1440, height: 920 },
      });
      await p.goto(pathToFileURL(html).href);
      await p.locator("article").first().waitFor();
      await p.screenshot({ path: html + ".png", fullPage: true });
    } finally {
      await browser.close();
    }
  }
}
