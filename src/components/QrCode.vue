<script setup lang="ts">
/** Drawn in the text color, without a background: put it dark on light, as some scanners can't read light on dark. */
import { computed } from 'vue'
import { encode } from 'uqr'

const props = defineProps<{ value: string }>()

/** Light modules around the code, inside the drawing; the card around it adds more. */
const BORDER = 2
/** Size of the three corner squares that scanners look for. */
const FINDER = 7
/** Corner radius of the dots, in modules. */
const R = 0.45

/** One dark module; corners without dark neighbours are rounded, so dots flow together. */
function dot(x: number, y: number, dark: (x: number, y: number) => boolean): string {
  const [up, right, down, left] = [dark(x, y - 1), dark(x + 1, y), dark(x, y + 1), dark(x - 1, y)]
  const radius = (a: boolean, b: boolean) => (a || b ? 0 : R)
  const [tl, tr, br, bl] = [radius(up, left), radius(up, right), radius(down, right), radius(down, left)]
  const corner = (r: number, dx: number, dy: number) => (r ? `a${r} ${r} 0 0 1 ${dx * r} ${dy * r}` : '')
  return (
    `M${x + tl} ${y}H${x + 1 - tr}${corner(tr, 1, 1)}V${y + 1 - br}${corner(br, -1, 1)}` +
    `H${x + bl}${corner(bl, -1, -1)}V${y + tl}${corner(tl, 1, -1)}z`
  )
}

/** The code with rounded shapes. Every module keeps its place and size, so it scans like a plain one. */
const qr = computed(() => {
  const { size, data } = encode(props.value, { ecc: 'M', border: BORDER })
  const far = size - BORDER - FINDER
  const finders = [
    { x: BORDER, y: BORDER },
    { x: far, y: BORDER },
    { x: BORDER, y: far },
  ]
  const inFinder = (x: number, y: number) =>
    finders.some((f) => x >= f.x && x < f.x + FINDER && y >= f.y && y < f.y + FINDER)
  const dark = (x: number, y: number) => !!data[y]?.[x] && !inFinder(x, y)
  let dots = ''
  data.forEach((row, y) => row.forEach((_, x) => (dots += dark(x, y) ? dot(x, y, dark) : '')))
  return { size, dots, finders }
})
</script>

<template>
  <svg
    class="qr"
    :viewBox="`0 0 ${qr.size} ${qr.size}`"
    role="img"
    aria-label="Scan to open the karaoke remote"
  >
    <path :d="qr.dots" />
    <template v-for="{ x, y } in qr.finders" :key="`${x},${y}`">
      <rect class="ring" :x="x + 0.5" :y="y + 0.5" width="6" height="6" rx="1.6" />
      <rect :x="x + 2" :y="y + 2" width="3" height="3" rx="0.9" />
    </template>
  </svg>
</template>

<style scoped>
.qr {
  display: block;
  width: 100%;
  height: auto;
  fill: currentColor;
}

.ring {
  fill: none;
  stroke: currentColor;
  stroke-width: 1;
}
</style>
