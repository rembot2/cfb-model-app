/**
 * Weighted Ridge Regression opponent-adjustment solver.
 *
 * Fits team-game observations for a single metric:
 *   y_i = intercept + HFA * siteIndicator_i + Off[offTeam_i] + Def[defTeam_i]
 *
 * Minimizes:
 *   sum_i w_i * (y_i - y_hat_i)^2 + lambda * (sum_t Off[t]^2 + sum_t Def[t]^2)
 *
 * Note: intercept (index 0) and HFA (index 1) are NOT penalized.
 */

export type RidgeObservation = {
  offTeam: string;
  defTeam: string;
  value: number;
  weight: number;
  /** +1 = offTeam at home, -1 = offTeam away, 0 = neutral site */
  siteIndicator: number;
};

export type RidgeFitResult = {
  intercept: number;
  homeFieldAdvantage: number;
  off: Record<string, number>;
  def: Record<string, number>;
  observations: number;
};

/**
 * Solves weighted Ridge regression via normal equations (X^T W X + lambda * D) beta = X^T W y
 * with Cholesky factorization (guaranteed SPD for lambda > 0 with small jitter on intercept/HFA).
 */
export function fitWeightedRidge(
  teams: string[],
  observations: RidgeObservation[],
  lambda: number
): RidgeFitResult {
  const nTeams = teams.length;
  const zeroMap = () => Object.fromEntries(teams.map((t) => [t, 0]));
  if (!nTeams || !observations.length) {
    return { intercept: 0, homeFieldAdvantage: 0, off: zeroMap(), def: zeroMap(), observations: 0 };
  }

  const teamIdx = new Map<string, number>();
  teams.forEach((team, i) => teamIdx.set(team, i));

  // Parameter layout: [0] = intercept, [1] = HFA, [2 .. 2+nTeams-1] = Off, [2+nTeams .. 2+2*nTeams-1] = Def
  const p = 2 + 2 * nTeams;
  const safeLambda = Math.max(1e-6, lambda);

  // Flat row-major symmetric normal matrix A = X^T W X + lambda * D, and RHS b = X^T W y
  const A = new Float64Array(p * p);
  const b = new Float64Array(p);
  let usedObs = 0;

  for (const obs of observations) {
    if (!Number.isFinite(obs.value) || !Number.isFinite(obs.weight) || obs.weight <= 0) continue;
    const oIdx = teamIdx.get(obs.offTeam);
    const dIdx = teamIdx.get(obs.defTeam);
    if (oIdx === undefined || dIdx === undefined) continue;

    const w = obs.weight;
    const y = obs.value;
    const s = Number.isFinite(obs.siteIndicator) ? obs.siteIndicator : 0;
    const cOff = 2 + oIdx;
    const cDef = 2 + nTeams + dIdx;
    usedObs += 1;

    // Sparse row indices/values: [(0, 1), (1, s), (cOff, 1), (cDef, 1)]
    // Accumulate RHS b
    b[0] += w * y;
    b[1] += w * s * y;
    b[cOff] += w * y;
    b[cDef] += w * y;

    // Accumulate upper triangle (and mirror lower triangle)
    A[0] += w;
    A[1] += w * s;
    A[cOff] += w;
    A[cDef] += w;

    A[p + 1] += w * s * s;
    A[p + cOff] += w * s;
    A[p + cDef] += w * s;

    A[cOff * p + cOff] += w;
    A[cOff * p + cDef] += w;
    A[cDef * p + cOff] += w;
    A[cDef * p + cDef] += w;
  }

  if (!usedObs) {
    return { intercept: 0, homeFieldAdvantage: 0, off: zeroMap(), def: zeroMap(), observations: 0 };
  }

  // Mirror row 0 and row 1 into column 0 and column 1
  for (let j = 1; j < p; j++) {
    A[j * p] = A[j];
  }
  for (let j = 2; j < p; j++) {
    A[j * p + 1] = A[p + j];
  }

  // Tiny ridge jitter strictly for numerical stability on unpenalized terms if HFA has zero variance (e.g. all neutral)
  A[0] += 1e-8;
  A[p + 1] += 1e-8;

  // Apply Ridge penalty ONLY to Off and Def coefficients (never intercept or HFA)
  for (let j = 2; j < p; j++) {
    A[j * p + j] += safeLambda;
  }

  const beta = solveCholesky(A, b, p);

  const off: Record<string, number> = {};
  const def: Record<string, number> = {};
  for (let i = 0; i < nTeams; i++) {
    off[teams[i]] = beta[2 + i];
    def[teams[i]] = beta[2 + nTeams + i];
  }

  return {
    intercept: beta[0],
    homeFieldAdvantage: beta[1],
    off,
    def,
    observations: usedObs
  };
}

function solveCholesky(A: Float64Array, b: Float64Array, n: number): Float64Array {
  const L = new Float64Array(n * n);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i * n + j];
      const rowI = i * n;
      const rowJ = j * n;
      for (let k = 0; k < j; k++) {
        sum -= L[rowI + k] * L[rowJ + k];
      }
      if (i === j) {
        L[rowI + j] = Math.sqrt(Math.max(sum, 1e-12));
      } else {
        L[rowI + j] = sum / L[rowJ + j];
      }
    }
  }

  // Forward substitution: L * z = b
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    const rowI = i * n;
    for (let k = 0; k < i; k++) {
      sum -= L[rowI + k] * z[k];
    }
    z[i] = sum / L[rowI + i];
  }

  // Back substitution: L^T * x = z
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = z[i];
    for (let k = i + 1; k < n; k++) {
      sum -= L[k * n + i] * x[k];
    }
    x[i] = sum / L[i * n + i];
  }

  return x;
}
