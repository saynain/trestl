import { memo, useId } from 'react';

/** A small railway print. The project's colour supplies the inks and its key places the sun. */
export const ProjectLandscape = memo(function ProjectLandscape({
  projectKey,
}: {
  projectKey: string;
}) {
  const id = useId();
  const seed = Array.from(projectKey).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const sun = 245 + (seed % 115);
  return (
    <svg className="project-landscape" viewBox="0 0 560 174" aria-hidden="true" focusable="false">
      <defs>
        <path id={id + '-fir'} d="M0 0l-4 12 2-1-4 9 3-1-5 9 7-1v4h2v-4l7 1-5-9 3 1-4-9 2 1Z" />
        <g id={id + '-pier'} fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M-6 0l-9 84M6 0l9 84M-9 26H9M-12 54H12M0 0v84" />
          <path d="M-6 1L9 26l-21 28 26 28M6 1L-9 26l21 28-26 28" strokeWidth="1.35" />
        </g>
        <g id={id + '-car'}>
          <path d="M0 0h45v10H0z" fill="var(--train)" />
          <path d="M-1 0q0-2 2-2h43l2 2M-1 10h47v2H-1z" />
          <path d="M4 4h37" stroke="var(--windows)" strokeWidth="4" strokeDasharray="4 2" />
          <path d="M4 12h6m25 0h6" stroke="currentColor" strokeWidth="3" />
        </g>
      </defs>
      <circle cx={sun} cy="42" r="23" fill="var(--sun)" />
      <g className="night-sky" fill="var(--sun)">
        <circle cx={sun - 10} cy="34" r="20" fill="var(--paper)" />
        {[
          [134, 42],
          [160, 20],
          [188, 39],
          [225, 16],
          [360, 36],
          [395, 17],
          [476, 23],
          [506, 30],
        ].map(([x, y]) => (
          <path
            key={x}
            transform={`translate(${x} ${y})`}
            d="M0 -2.7L.6 -.6 2 0 .6 .6 0 2.7 -.6 .6 -2 0 -.6 -.6Z"
          />
        ))}
      </g>
      <g fill="var(--paper)" opacity=".88">
        <path d="M92 44h56l-13-3q-10-16-21-2l-12 1ZM364 28h76l-23-4q-5-8-16-5-10-11-21 4Z" />
        <path d="M189 58h99l-18-4h-20q-8-10-23-4l-17 1z" />
      </g>
      <path
        fill="var(--ridge)"
        d="M0 133l108-43 15 3 38-27 20 4 40-29 16 11 11-3 63 37 50-31 19 3 53-33 20 11 15-3 46 28 46-23v136H0Z"
      />
      <path
        fill="var(--paper)"
        opacity=".72"
        d="M189 64l32-23 16 11 11-3 23 14-24-7-3 6-11-7-14 3 5-9ZM391 51l42-26 20 11 15-3 25 17-21-9-7 6-18-9-8 6-9-10-10 12 1-7Z"
      />
      <path
        fill="var(--hill)"
        d="M0 146l95-47 45-4 55-23 33 4 68 28 34-9 69-26 32-3 41-23 28 3 60-35v163H0Z"
      />
      <path
        fill="var(--bank)"
        d="M0 155l97-35 35-21 37-6 45 5 58 27 36 6 98-35 69-17 85-45v140H0Z"
      />
      <path fill="var(--water)" d="M0 133h560v41H0z" />
      <path
        d="M164 140h198m-70 4h111m-210 7h98m8 9h121m-276 5h97"
        stroke="var(--paper)"
        strokeWidth="1.6"
        opacity=".7"
      />
      <g fill="currentColor">
        {Array.from({ length: 7 }, (_, n) => (
          <use key={n} href={'#' + id + '-pier'} x={142 + n * 57} y="97" />
        ))}
        <path d="M84 91h466v6H84zM89 87h461v1H89z" />
        <path d="M89 89h461" stroke="currentColor" strokeWidth="5" strokeDasharray="1 7" />
        <path d="M94 98h450" stroke="currentColor" strokeWidth="4" strokeDasharray="26 31" />
        <g transform={`translate(${240 + (seed % 40)} 76)`}>
          <use href={'#' + id + '-car'} />
          <use x="49" href={'#' + id + '-car'} />
          <use x="98" href={'#' + id + '-car'} />
          <path d="M147-2h20l5 6h16l5 7h-46z" fill="var(--train)" />
          <path d="M151 0h13l3 4h-16z" fill="var(--windows)" />
          <path d="M146 10h48v2h-48zM151 12h7v2h-7zM180 12h7v2h-7zM147-3h19v2h-19z" />
        </g>
        <path
          fill="var(--grove)"
          d="M0 174v-20l102-41 51-8 56 24 46 11 41 34zM328 174l59-42 39-6 55-35 24-8 55-27v118z"
        />
        {[...Array(35)].map((_, i) => {
          const x = i < 15 ? 96 + i * 10 : 366 + (i - 15) * 11;
          const y = i < 15 ? 105 + Math.abs(147 - x) * 0.46 : 138 - (x - 366) * 0.44;
          const size = 0.48 + ((seed + i * 23) % 13) / 20;
          return (
            <use
              key={i}
              href={'#' + id + '-fir'}
              transform={`translate(${x} ${y - size * 27}) scale(${size})`}
              fill="var(--grove)"
            />
          );
        })}
        <path d="M0 174v-35l65-5 45-13 52 20 36 8 42 25zM375 174l61-29 45-9 38-23 41-6v67z" />
        {[
          [48, 97, 1.25],
          [82, 78, 1.8],
          [103, 91, 1.3],
          [126, 115, 1],
          [166, 128, 0.8],
          [433, 126, 0.85],
          [466, 98, 1.5],
          [495, 86, 1.6],
          [524, 45, 2.7],
          [552, 74, 1.8],
        ].map(([x, y, s]) => (
          <use key={x} href={'#' + id + '-fir'} transform={`translate(${x} ${y}) scale(${s})`} />
        ))}
      </g>
      <path
        className="day-sky"
        d="M153 31q5-1 8 4 3-6 9-6m-39 11q4-1 6 3 2-4 6-4m28-19q4 0 6 3 2-4 6-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
});
