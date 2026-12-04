<script setup lang="ts">
withDefaults(defineProps<{ name: string; size?: number }>(), { size: 17 })
const paths: Record<string, string> = {
  canvas: 'M7 4h10v5H7z M4 15h6v5H4z M15 15h5v5h-5z M12 9v3M7 12h11M7 12v3M18 12v3',
  script: 'M5 3h10l4 4v14H5z M14 3v5h5M8 12h8M8 16h6',
  adapt: 'm14 4 6 6M4 20l2-6L17 3l4 4L10 18z M3 5h5M5 3v5',
  polish: 'm5 18 10-10 3 3L8 21z M14 3v3M19 5h3M20 16v4M18 18h4M4 8v4M2 10h4',
  add: 'M12 5v14M5 12h14',
  export: 'M12 15V3m-4 4 4-4 4 4M5 13v7h14v-7',
  expand: 'M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5',
  restore: 'M8 8V3h13v13h-5M3 8h13v13H3z',
  dock: 'M3 4h18v16H3z M15 4v16',
  undock: 'M8 4h13v13h-4M3 9h13v12H3z M11 4h10v10',
  chevron: 'm8 10 4 4 4-4',
  arrow: 'M5 12h14m-5-5 5 5-5 5',
  reference: 'M9 7H6v10h3M15 7h3v10h-3M10 12h4',
  search: 'M15.5 15.5 20 20M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0z',
  book: 'M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v14',
  edit: 'm14 5 5 5M4 20l5-1L21 7l-4-4L5 15z',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  branch: 'M5 3v4l12 10v4M5 21v-4l4-4M14 9l4-4M14 5h4v4',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  copy: 'M8 8h12v13H8zM5 16H3V3h12v2',
  mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
  usage: 'M12 3a9 9 0 1 1-8 5M12 3v4',
  tool: 'M14 6a5 5 0 0 0 6 6l-2-2-2-2 3-3a5 5 0 0 0-5 1zM14 11l-9 9-2-2 9-9',
  thought: 'M4 8c-3 4 10 12 15 9S11 4 6 5M5 18c4 4 16-8 13-12S1 13 5 18z',
  close: 'm6 6 12 12M18 6 6 18'
}
</script>
<template><svg :width="size" :height="size" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path :d="paths[name] || paths.script" /></svg></template>
