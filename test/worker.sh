set -eu
temp=$(mktemp -d .syncvibe-XXXXXX)
set -C

if test -e examples/kanban.sync.vibe; then exit 1; fi
trap 'rm -f examples/kanban.sync.vibe; rm -rf "$temp"' EXIT
node bin/syncvibe.mjs lower examples/kanban.sync > examples/kanban.sync.vibe
echo '{"compilerOptions":{"target":"ES2023","module":"NodeNext","rewriteRelativeImportExtensions":true,"strict":true,"types":["node"],"skipLibCheck":true,"rootDir":"..","outDir":"../dist"},"vibe":{"sidecarDir":"./types","experimental":["builtins"]},"files":["../test/pool.vibe"]}' > "$temp/tsconfig.json"
node_modules/.bin/vibe -p "$temp" --pretty false
rm -f dist/worker.db*
node test/worker.mjs
