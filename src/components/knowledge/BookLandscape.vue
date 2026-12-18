<template>
  <svg viewBox="0 0 540 210" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="kbVistaFade">
        <stop stop-color="#000"/>
        <stop offset=".32" stop-color="#fff"/>
      </linearGradient>
      <mask id="kbVistaMask" maskUnits="userSpaceOnUse" x="0" y="0" width="540" height="210">
        <path fill="url(#kbVistaFade)" d="M0 0h540v210H0z"/>
      </mask>
      <radialGradient id="kbVistaHalo">
        <stop stop-color="#fff1bb" stop-opacity=".72"/>
        <stop offset=".42" stop-color="#b6d2a2" stop-opacity=".34"/>
        <stop offset="1" stop-color="#6dabaa" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="kbVistaMoon" x2="0" y2="1">
        <stop stop-color="#fff1bf"/>
        <stop offset="1" stop-color="#efbd7a"/>
      </linearGradient>
      <linearGradient id="kbVistaMist" x2="0" y2="1">
        <stop stop-color="#406c70"/>
        <stop offset="1" stop-color="#9fbead"/>
      </linearGradient>
      <linearGradient id="kbVistaRock" x2=".24" y2="1">
        <stop stop-color="#154049"/>
        <stop offset=".67" stop-color="#367074"/>
        <stop offset="1" stop-color="#71a399"/>
      </linearGradient>
      <linearGradient id="kbVistaWater" x2="0" y2="1">
        <stop stop-color="#65998e"/>
        <stop offset=".46" stop-color="#376965"/>
        <stop offset="1" stop-color="#19393f"/>
      </linearGradient>
      <linearGradient id="kbVistaSail" x1=".22" x2="1" y2=".4">
        <stop stop-color="#ffefb2"/>
        <stop offset=".55" stop-color="#f9c875"/>
        <stop offset="1" stop-color="#d07a40"/>
      </linearGradient>
      <path id="kbVistaPine" d="M0 0q3 -10 1 -25l-2 20 -3 -2 -11 2 7 -5 -3 1 4 -4 -4 1 9 -7 -6 2 4 -5 -3 1 5 -6 -3 1 4 -7 1 -5 4 10 -1 -1 3 4 -3 -1 5 6 -4 -1 7 6 -7 -2 5 5 -3 -1 7 6 -5 -1 9 5 -10 -1 -6 -2 1 7z"/>
      <g id="kbVistaGulls" fill="#132f34">
        <path d="M0 0q6 0 9 3 3 -6 10 -5 -6 1 -9 8Q7 2 0 0"/>
        <path d="M26 -11q4 0 6 2 1 -3 6 -4 -4 3 -5 6 -4 -3 -7 -4"/>
        <path d="M22 7q4 -1 7 1 2 -4 7 -4 -4 1 -6 6 -4 -3 -8 -3"/>
      </g>
    </defs>

    <g mask="url(#kbVistaMask)">
      <ellipse cx="350" cy="94" rx="248" ry="165" fill="url(#kbVistaHalo)"/>
      <circle cx="355" cy="74" r="44" fill="url(#kbVistaMoon)"/>
      <g fill="#efe4be" opacity=".33">
        <path d="M169 66q56 -3 76 -2 18 -6 22 -3l13 -1q6 -4 14 1l35 1 -15 1 28 1z"/>
        <path d="M311 46q-15 -1 -21 1l-24 1 36 1zM354 79l48 -2 21 -3 41 4 -53 3z"/>
      </g>
      <path fill="url(#kbVistaMist)" d="M0 97q61 17 89 8l51 -20 21 4 19 -4q12 -9 15 -9l20 11 20 -5 19 14 14 -5q10 -7 21 -4l8 4q11 -5 19 0l19 10q15 -7 22 -5l10 2 22 -10q8 -5 11 -4l18 6 18 -7 17 7 36 -11 27 17 34 -2v70H0z"/>
      <path fill="url(#kbVistaRock)" d="M0 110l64 6 32 -16Q122 71 148 78l15 -4q17 4 22 13l11 9 14 3 9 7 12 -8 12 -1q24 -18 36 -15l17 16 10 4 15 9 19 3 27 12q19 -7 21 -13l17 -19 10 -3 14 -16q14 -11 24 -26l12 -4 13 6 7 9q25 16 37 16l18 -12v99H0z"/>
      <g fill="#afd2b0" opacity=".27">
        <path d="M464 46l-10 7 -4 9 -8 8 -9 19 3 -12 -12 8 9 -3 -18 16 9 -7 -19 8 -7 9 -19 13 25 -26 10 -3 13 -15 17 -16 9 -12z"/>
        <path d="M461 59l-3 9 -10 11 -2 8 5 -8 9 -5 -4 1 6 -6zM278 82l18 16 10 5 14 8 -19 -6 -11 -7 4 7 -9 -9z"/>
      </g>
      <path fill="#b9d3bf" opacity=".34" d="M133 112l91 -4 33 -1 -20 3 72 3 -50 4 8 2 -51 -2zM316 128q42 -9 57 -6l75 -4 -43 7 -1 2 -50 1z"/>
      <path fill="#295254" d="M0 116l49 -9 10 -9 24 -8 13 -2 21 -11 11 2 27 25 12 5 17 4 19 10q38 8 42 13l42 8 46 7H0zM346 151l30 -9 16 -11 12 -2q25 -11 40 -31l17 -6 12 2 28 -14 28 -27 11 -4v102z"/>
      <path fill="#417271" d="M381 141l24 -10 10 -6 19 -13 11 -13 14 -5 -6 5 -6 2 -11 17 -13 4 -15 13 3 -5zM131 85l24 20 12 5 14 3 22 11 -29 -9 -15 -2 -12 -6 4 5 -17 -11 11 4z"/>
      <use href="#kbVistaGulls" transform="translate(289 58) rotate(-5)"/>
      <use href="#kbVistaGulls" transform="translate(247 49) scale(.55)"/>
      <path fill="url(#kbVistaWater)" d="M0 149h540v61H0z"/>
      <g fill="#eac58b">
        <path opacity=".43" d="M299 150h116l-51 2 18 1 -66 1 30 -2zM298 158l69 -3 43 2 -51 1 18 2 -30 1zM332 165l72 -2 -21 3h-51z"/>
        <path opacity=".23" d="M279 171l49 -2 70 2 -24 1zM345 178l-80 2 24 1 -54 1 58 2 33 -1zM359 189l39 -2 40 2 -53 1z"/>
      </g>
      <g fill="#b8dbc4" opacity=".5">
        <path d="M142 160l146 -4 -24 3zM207 163h79l-50 2zM366 154l69 -2 -31 2zM399 174l78 -3 -31 3zM382 181l52 -1 -3 2zM172 193l79 -3 -17 3zM297 202h40l-18 2zM405 198l54 -2 -12 2z"/>
      </g>
      <g fill="#183c41">
        <use href="#kbVistaPine" transform="translate(473 141) scale(.68)"/>
        <use href="#kbVistaPine" transform="translate(495 141) scale(1.1)"/>
        <use href="#kbVistaPine" transform="translate(458 144) scale(.55)"/>
        <use href="#kbVistaPine" transform="translate(444 147) scale(.45)"/>
        <path d="M387 156l43 -8 6 -3 30 -6q34 -5 49 -29l25 -18v74l-13 2 -51 -6z"/>
        <use href="#kbVistaPine" transform="translate(186 148) scale(.65)"/>
        <use href="#kbVistaPine" transform="translate(166 151) scale(.9)"/>
        <use href="#kbVistaPine" transform="translate(137 146) scale(1.25)"/>
        <path d="M0 94q54 -1 97 36l28 5 24 4 18 6 26 -1 23 7 44 3 30 2 -118 3 -61 14L0 176z"/>
      </g>

      <!-- The nearer bank frames a patch of light on the lake. -->
      <g fill="#0e282f">
        <use href="#kbVistaPine" transform="translate(501 172) scale(1.4)"/>
        <use href="#kbVistaPine" transform="translate(527 158) scale(2.3)"/>
        <use href="#kbVistaPine" transform="translate(476 181) scale(.7)"/>
        <path d="M540 153l-8 5 -13 2 -10 9 -31 8 -5 5 -24 3 -9 6 -15 1 -10 7 -44 11h169z"/>
        <path d="M0 156l65 -10 49 16 9 7 12 1 14 5 22 1 12 4 58 4 -44 3 -18 -1 -42 13 -19 11H0z"/>
      </g>
      <g transform="translate(336 180)">
        <path fill="#0e242a" d="M-47 -10q36 12 94 -2l-10 10 -7 2h-55q-11 -2 -22 -10"/>
        <path d="M-8 -6v-75m20 73v-54" stroke="#1a2826" stroke-width="1.7"/>
        <path fill="url(#kbVistaSail)" d="M-7 -79q-27 31 -26 67l33 -5q-10 -30 -7 -62M12 -59q16 16 22 42l-27 2q9 -20 5 -44"/>
        <path fill="none" stroke="#793c22" opacity=".78" d="M-12 -73l5 3m-12 8 12 3m-19 11 20 1m-24 12 26 -1m-28 14 30 -4m16 -25 5 1m-5 10 12 -1m-13 13 17 -2"/>
        <path fill="#14262b" d="M-18 -5v-6h-3l5 -4H0l5 4h-4v7z"/>
        <path stroke="#ffd58a" stroke-width="3" d="M-15 -9h3m2 0h3m2 0h3"/>
        <path stroke="#c39555" stroke-width="1" fill="none" d="M-42 -8q25 10 85 -2"/>
        <path fill="#152c2d" opacity=".63" d="M-32 2h68l-17 4 6 2 -32 1 16 3h-29l9 -3 -18 -2 13 -2z"/>
        <path fill="#ffc577" opacity=".68" d="M-48 1h24l-25 1zM-29 5l22 -1 -5 2zM-24 11l17 2 -11 1zM7 10l26 -1 -21 3zM-39 15l17 -1 23 3 -29 1zM16 15l9 -1 12 1 -16 2zM-25 22l20 -2 -3 2z"/>
      </g>
    </g>
  </svg>
</template>
