/** Contours on the summary's map share the workspace palette, including in dark themes. */
export function RoadmapTerrain() {
  return (
    <svg className="roadmap-terrain" viewBox="0 0 520 170" aria-hidden="true" fill="none">
      <g stroke="currentColor" strokeWidth=".85">
        {[
          'M-146 -30 C-142 -69 -93 -52 -73 -94 S-26 -145 14 -115 S103 -93 102 -48 S161 8 119 62 S26 70 5 99 S-57 149 -78 99 S-77 47 -120 33 Q-163 15 -146 -30Z',
          'M-137 4 C-124 -21 -75 0 -68 -43 S-43 -96 -9 -70 S32 -41 76 -54 S119 -6 84 10 S49 51 42 87 S-24 145 -61 109 S-57 70 -98 51 Q-154 43 -137 4Z',
          'M-160 -20 C-111 -64 -106 -23 -63 -73 S-31 -113 21 -91 S40 -18 101 -20 S148 46 82 69 S-16 113 -46 72 S-211 26 -160 -20Z',
        ].map((path, i) => (
          <g
            key={path}
            transform={
              [
                'translate(421 54) rotate(-19)',
                'translate(132 178) rotate(-18)',
                'translate(185 -76) rotate(12)',
              ][i]
            }
          >
            {Array.from({ length: 13 }, (_, n) => (
              <path
                key={n}
                d={path}
                transform={`scale(${1.48 - n * 0.112})`}
                vectorEffect="non-scaling-stroke"
                strokeOpacity={n % 4 === 0 ? 0.36 : 0.22}
                fill="currentColor"
                fillOpacity={n % 3 === 0 ? 0.046 : 0}
              />
            ))}
          </g>
        ))}
      </g>
      <path
        d="M325 -12 C346 34 294 25 287 51 S256 61 260 86 S314 112 282 137 S232 145 222 184"
        stroke="var(--bg)"
        strokeWidth="5"
      />
      <path
        d="M325 -12 C346 34 294 25 287 51 S256 61 260 86 S314 112 282 137 S232 145 222 184"
        stroke="var(--info)"
        strokeOpacity=".33"
        strokeWidth="3"
      />
      <path
        d="M108 36h10m-5 -5v10 M226 26h10m-5 -5v10 M351 133h10m-5 -5v10 M486 98h10m-5 -5v10"
        stroke="currentColor"
        strokeOpacity=".64"
      />
      <g stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path
          d="M54 178 C59 129 149 155 152 119 S105 91 153 66 S221 66 228 89 S277 114 318 84 S337 36 366 38 S387 69 421 54"
          strokeDasharray="4 5"
        />
        {[
          [152, 119],
          [228, 89],
          [318, 84],
        ].map(([cx, cy]) => (
          <circle key={cx} cx={cx} cy={cy} r="4.6" fill="var(--bg)" />
        ))}
        <circle cx="421" cy="54" r="8" strokeOpacity=".3" fill="var(--bg)" />
        <circle cx="421" cy="54" r="3" fill="var(--accent)" />
        <path d="M421 53V21" />
        <path d="M421 22c8 -6 15 6 25 0l-3 7 3 6c-10 6 -17 -6 -25 0z" fill="var(--accent)" />
      </g>
    </svg>
  );
}
