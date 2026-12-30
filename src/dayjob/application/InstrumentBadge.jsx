export function InstrumentBadge({ level }) {
  const instrument = ['acoustic', 'electric', 'drums'][level] ?? 'acoustic';
  const gold = 'var(--good)';
  const ink = 'var(--on-good)';

  return (
    <g data-instrument={instrument}>
      <circle r="24" fill={gold} />
      <circle r="22.8" stroke={ink} strokeWidth="1" opacity="0.28" />

      {instrument === 'acoustic' && (
        <g transform="rotate(40)" fill={ink}>
          {/* Headstock, tuning pegs and neck */}
          <path d="M-4.4 -18.6H4.4M-4.4 -15.6H4.4" stroke={ink} strokeWidth="1.5" strokeLinecap="round" />
          <path d="M-2.7 -20.8H2.7L2.2 -13.4H1.7V-2H-1.7V-13.4H-2.2Z" />
          {/* Hourglass body */}
          <path d="M0 -3.6C-4.4 -3.6 -7.8 -2 -7.8 1.4C-7.8 4 -5.4 4.6 -5.4 6.6C-5.4 8.8 -10.4 9 -10.4 13.6C-10.4 17.8 -6 20 0 20C6 20 10.4 17.8 10.4 13.6C10.4 9 5.4 8.8 5.4 6.6C5.4 4.6 7.8 4 7.8 1.4C7.8 -2 4.4 -3.6 0 -3.6Z" />
          {/* Sound hole and bridge */}
          <circle cy="4.6" r="3" fill={gold} />
          <rect x="-4.2" y="13" width="8.4" height="2" rx="1" fill={gold} />
        </g>
      )}

      {instrument === 'electric' && (
        <g transform="rotate(-35)" fill={ink}>
          {/* Pointed headstock and slim neck */}
          <path d="M-1.6 1V-13L-4 -16.4L4 -20.8L1.6 -14.6V1Z" />
          {/* Body with long and short horns */}
          <path d="M-2 -2Q-6.5 -2.5 -10.5 -9.8C-11 -3.5 -7 0.5 -7 5C-7 8.5 -11 9.5 -11 14C-11 18.5 -6.5 20.5 -1 19.5C4 18.6 10.5 19 10.5 13C10.5 9.5 6.6 9 6.6 5.5C6.6 2 10 -0.5 9.5 -6.8Q6.5 -0.5 2 0Z" />
          {/* Pickups */}
          <path d="M-3.5 1.5H3.5V3.2H-3.5ZM-3.5 4.8H3.5V6.5H-3.5Z" fill={gold} />
          {/* Lightning cutout, counter-rotated so it stands upright */}
          <path transform="translate(0 12.6) rotate(35)" d="M1.8 -6L-4 1H-0.6L-1.8 6L4 -1.2H0.6Z" fill={gold} />
        </g>
      )}

      {instrument === 'drums' && (
        <g transform="translate(0 -1)" fill={ink}>
          {/* Cymbal stands */}
          <path
            d="M-12 -15V14.4M-14.4 14.4L-12 10.4L-10.4 14.4M12 -15V14.4M14.4 14.4L12 10.4L10.4 14.4"
            fill="none"
            stroke={ink}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Cymbals */}
          <ellipse rx="5.8" ry="1.8" transform="translate(-12 -12.3) rotate(-14)" />
          <ellipse rx="5.8" ry="1.8" transform="translate(12 -12.3) rotate(14)" />
          {/* Toms */}
          <rect x="-8.9" y="-8.4" width="8" height="7" rx="1.4" />
          <rect x="0.9" y="-8.4" width="8" height="7" rx="1.4" />
          <path d="M-8.9 -5.8H-0.9M0.9 -5.8H8.9" stroke={gold} strokeWidth="1.1" />
          {/* Kick drum */}
          <circle cy="9.4" r="9.3" />
          <circle cy="9.4" r="6.6" fill="none" stroke={gold} strokeWidth="1.5" />
        </g>
      )}
    </g>
  );
}
