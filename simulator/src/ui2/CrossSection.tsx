// Side section through the test pile, drawn like a CAD section on a dark
// model-space background:
// concrete hatch, earth below, the void with the tapper, and the probe.
import type { Setup } from './kit'

const GROUND = 178
const M = 50 // px per metre

const profile: [number, number][] = [
  [62, 0],
  [88, 0.5],
  [120, 0.82],
  [162, 1],
  [208, 0.94],
  [252, 1],
  [288, 0.72],
  [316, 0.36],
  [336, 0],
]

function surfaceY(x: number, h: number) {
  for (let i = 0; i < profile.length - 1; i++) {
    const [x0, f0] = profile[i]
    const [x1, f1] = profile[i + 1]
    if (x >= x0 && x <= x1) return GROUND - h * (f0 + ((f1 - f0) * (x - x0)) / (x1 - x0))
  }
  return GROUND
}

interface Props {
  setup: Setup
  alert: boolean
  tapping: boolean
}

export function CrossSection({ setup, alert, tapping }: Props) {
  const h = setup.rubble === 'none' ? 0 : setup.rubble === 'thin' ? M : 2 * M
  const pile = profile.map(([x, f]) => `${x},${GROUND - h * f}`).join(' ')
  // the void sits low in the pile; smaller in the thin pile
  const vTop = GROUND - Math.min(h * 0.62, 46)
  const voidPts = `186,${GROUND - 3} 182,${vTop + 10} 196,${vTop} 236,${vTop + 4} 252,${vTop + 14} 248,${GROUND - 3}`

  let probe = { x: 168, y: GROUND - 14 }
  if (setup.rubble !== 'none') {
    if (setup.position === 'surface') probe = { x: 140, y: surfaceY(153, h) - 14 }
    else probe = { x: 190, y: vTop + 10 }
  }
  const onPole = setup.rubble !== 'none' && setup.position === 'pole'
  const antX = probe.x + 22
  const antTop = onPole ? surfaceY(antX, h) - 46 : probe.y - 16
  const arrowY = Math.min(antTop + 2, GROUND - 40)

  return (
    <svg className="xs" viewBox="0 0 400 236" role="img" aria-label="Section through the test pile showing where the probe sits">
      <defs>
        <pattern id="xs-conc" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="#767b82" strokeWidth="0.7" />
        </pattern>
        <pattern id="xs-earth" width="14" height="10" patternUnits="userSpaceOnUse">
          <path d="M1 3h5M8 8h4M3 8h1M10 3h1" stroke="#7d7262" strokeWidth="0.8" />
        </pattern>
        <marker id="xs-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10z" fill="#d0d3d7" />
        </marker>
        <marker id="xs-tick" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="8" markerHeight="8" orient="auto">
          <path d="M2 8L8 2" stroke="#d0d3d7" strokeWidth="1.2" />
        </marker>
      </defs>

      {/* earth */}
      <rect x="0" y={GROUND} width="400" height={236 - GROUND} fill="url(#xs-earth)" />
      <line x1="0" y1={GROUND} x2="400" y2={GROUND} stroke="#d0d3d7" strokeWidth="1.2" />

      {h > 0 && (
        <g>
          <polygon points={pile} fill="#1f2124" />
          <polygon points={pile} fill="url(#xs-conc)" stroke="#d0d3d7" strokeWidth="1.2" />
          {/* a few slab edges so it reads as broken concrete */}
          <path
            d={`M96 ${GROUND - h * 0.36} L140 ${GROUND - h * 0.48} M262 ${GROUND - h * 0.66} L300 ${GROUND - h * 0.4} M118 ${GROUND - h * 0.7} L160 ${GROUND - h * 0.74}`}
            stroke="#d0d3d7"
            strokeWidth="1"
          />
          <polygon points={voidPts} fill="#1f2124" stroke="#d0d3d7" strokeWidth="1" />
          {/* dimension */}
          <line x1="40" y1={GROUND} x2="40" y2={GROUND - h} stroke="#d0d3d7" strokeWidth="0.8" markerStart="url(#xs-tick)" markerEnd="url(#xs-tick)" />
          <line x1="34" y1={GROUND - h} x2="160" y2={GROUND - h} stroke="#6b6f75" strokeWidth="0.5" strokeDasharray="2 2" />
          <text x="34" y={GROUND - h / 2} fontSize="10.5" textAnchor="middle" transform={`rotate(-90 34 ${GROUND - h / 2})`} fill="#d0d3d7">
            {setup.rubble === 'thin' ? 'about 1 m' : 'about 2 m'}
          </text>
        </g>
      )}

      {/* tapper in the void */}
      <g>
        <rect x="226" y={GROUND - 16} width="14" height="10" fill="#1f2124" stroke="#d0d3d7" strokeWidth="1" />
        <line x1="233" y1={GROUND - 6} x2="233" y2={GROUND - 1} stroke="#d0d3d7" strokeWidth="1.6" />
        {tapping &&
          [7, 12, 17].map((r) => (
            <path key={r} d={`M${224 - r * 0.35} ${GROUND - 18 - r * 0.25} a${9 + r} ${9 + r} 0 0 0 0 ${10 + r * 0.5}`} fill="none" stroke="#ff6e6e" strokeWidth="0.9" />
          ))}
        <line x1="240" y1={GROUND - 13} x2="300" y2={GROUND + 22} stroke="#d0d3d7" strokeWidth="0.6" />
        <text x="302" y={GROUND + 26} fontSize="10.5" fill="#d0d3d7">
          Solenoid tapper{tapping ? ', tapping' : ''}
        </text>
      </g>

      {/* pole */}
      {onPole && (
        <g>
          <line x1={antX - 1.5} y1={probe.y} x2={antX - 1.5} y2={antTop + 8} stroke="#d0d3d7" strokeWidth="1" />
          <line x1={antX + 1.5} y1={probe.y} x2={antX + 1.5} y2={antTop + 8} stroke="#d0d3d7" strokeWidth="1" />
        </g>
      )}
      {/* antenna */}
      <line x1={antX} y1={onPole ? antTop + 8 : probe.y} x2={antX} y2={antTop} stroke="#d0d3d7" strokeWidth="1.6" />
      <circle cx={antX} cy={antTop} r="2" fill="#d0d3d7" />

      {/* probe */}
      <rect x={probe.x} y={probe.y} width="28" height="13" rx="2" fill={alert ? '#e53935' : '#1f2124'} stroke="#d0d3d7" strokeWidth="1.2" />
      <text x={probe.x + 14} y={probe.y + 9.5} fontSize="8.5" textAnchor="middle" fill={alert ? '#fff' : '#d0d3d7'} fontWeight="bold">
        1001
      </text>

      {/* radio path to the gateway */}
      <line x1={antX + 6} y1={arrowY} x2="392" y2={arrowY} stroke="#d0d3d7" strokeWidth="0.9" strokeDasharray="4 3" markerEnd="url(#xs-arr)" />
      <text x="392" y={arrowY - 5} fontSize="10.5" textAnchor="end" fill="#d0d3d7">
        to GW1, {setup.distance} m
      </text>

      {/* scale */}
      <line x1="10" y1="228" x2={10 + M} y2="228" stroke="#d0d3d7" strokeWidth="1" />
      <line x1="10" y1="224" x2="10" y2="232" stroke="#d0d3d7" strokeWidth="1" />
      <line x1={10 + M} y1="224" x2={10 + M} y2="232" stroke="#d0d3d7" strokeWidth="1" />
      <text x={14 + M} y="231" fontSize="10" fill="#d0d3d7">
        1 m
      </text>
    </svg>
  )
}
