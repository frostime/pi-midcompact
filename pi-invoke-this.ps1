# Local dev launcher: loads this checkout as the only instance of the package.
# .pi/settings.json filters the published npm copy out of this project; it needs
# the package installed at user scope (pi install npm:pi-midcompact).
# The debug preview extension (dev/midcompact-debug-ui.ts) is never part of the production install.
pi -e ".\src\index.ts" -e ".\dev\midcompact-debug-ui.ts" --skill ".\skills\midcompact" $args
