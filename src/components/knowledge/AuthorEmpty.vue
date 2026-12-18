<script setup lang="ts">
defineProps<{kind:'memory'|'belief'|'branch';title:string;description:string}>()
</script>

<template>
  <div class="author-empty">
    <svg viewBox="0 0 208 136" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <ellipse cx="104" cy="112" rx="79" ry="9" fill="#0c101988" stroke="none"/>
      <path d="M15 78h9m-4-5v10M169 50h10m-5-5v10M146 20h6m-3-3v6" stroke="#eac287"/>
      <g v-if="kind==='memory'">
        <rect x="48" y="30" width="102" height="78" rx="7" fill="#272549" stroke="#c0b3ff" transform="rotate(-12 99 69)"/>
        <g transform="rotate(6 108 69)">
          <rect x="57" y="29" width="102" height="78" rx="7" fill="#18323a"/>
          <path d="M74 52h29m-29 15h65M74 80h49" stroke-width="3"/>
          <path d="M124 28v25l9-6 9 6V28" fill="#ffd08b" stroke="#ffd08b"/>
        </g>
      </g>
      <g v-else-if="kind==='belief'">
        <path d="M55 23h57a13 13 0 0 1 13 13v17a13 13 0 0 1-13 13H82L63 80V66h-8a13 13 0 0 1-13-13V36a13 13 0 0 1 13-13Z" fill="#2c2745" stroke="#c0b3ff"/>
        <path d="M64 42h36m-36 10h22" stroke="#c0b3ff" stroke-width="3"/>
        <path d="M106 55h44a13 13 0 0 1 13 13v17a13 13 0 0 1-13 13h-4v14l-18-14h-22a13 13 0 0 1-13-13V68a13 13 0 0 1 13-13Z" fill="#18323a"/>
        <circle v-for="x in [114,128,142]" :key="x" :cx="x" cy="77" r="2" fill="currentColor"/>
      </g>
      <g v-else>
        <path d="M46 93h31c22 0 12-50 43-50h33" stroke="#c0b3ff" stroke-width="3"/>
        <path d="M46 93h107" stroke-width="3"/>
        <circle cx="46" cy="93" r="10" fill="#193f43"/>
        <circle cx="153" cy="93" r="10" fill="#193f43"/>
        <circle cx="153" cy="43" r="10" stroke="#c0b3ff" fill="#31294a"/>
        <path d="m122 37 6 6-6 6m0 38 6 6-6 6"/>
      </g>
    </svg>
    <h3>{{title}}</h3>
    <p>{{description}}</p>
    <slot/>
  </div>
</template>

<style scoped>
.author-empty{display:grid;justify-items:center;align-content:center;gap:14px;min-height:340px;text-align:center;
  border:1px solid var(--kb-line);border-radius:18px;padding:26px 18px;
  background:radial-gradient(ellipse at top,#233a41aa,transparent 65%),#141820}
.author-empty svg{width:170px;color:#80dfce}
.author-empty p{max-width:32em;text-wrap:balance}
</style>
