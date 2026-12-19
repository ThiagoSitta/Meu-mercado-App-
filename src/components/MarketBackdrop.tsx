import React, { useState } from 'react';
import marketBackdropImg from '../assets/images/market_aisle_backdrop_1797696374119.jpg';

export const MarketBackdrop: React.FC = () => {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 pointer-events-none select-none overflow-hidden bg-gradient-to-br from-emerald-50/70 via-slate-50 to-amber-50/40"
    >
      {!imgFailed && (
        <img
          src={marketBackdropImg}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover object-center opacity-[0.18] saturate-[0.9] scale-[1.01]"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-slate-50/75 via-slate-50/60 to-slate-50/85" />
    </div>
  );
};
