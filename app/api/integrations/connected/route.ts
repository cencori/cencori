/**
 * Where Composio sends someone after they connect an app to an agent. The
 * console's Add integration panel opened this window and is watching for the
 * connection, so all this page does is close itself (or say it's done, when
 * a browser won't let it).
 */
export function GET() {
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connected</title>
<style>
:root { color-scheme: light dark; }
body { margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center; font: 14px -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; color: #666; background: #fff; }
@media (prefers-color-scheme: dark) { body { background: #000; color: #999; } }
</style>
</head>
<body>
<p>Connected. You can close this window.</p>
<script>window.close();</script>
</body>
</html>`;
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
