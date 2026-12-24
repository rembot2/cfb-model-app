import fs from 'node:fs';
import path from 'node:path';
import {
  predictMlGame,
  ML_RAW_WEIGHTS,
  type MlFeatureName,
  type MlGameFeatures
} from '../lib/model/ml-predict';

const PARITY_PATH = path.join(process.cwd(), '.cache', 'ml', 'antisym_parity.json');

type ParityRow = {
  features: MlGameFeatures;
  py_margin: number;
  py_prob: number;
};

function main() {
  const rows: ParityRow[] = JSON.parse(fs.readFileSync(PARITY_PATH, 'utf8'));
  let maxMarginDiff = 0;
  let maxProbDiff = 0;
  let maxSymDiff = 0;
  let maxProbSumDiff = 0;
  let maxContribSumDiff = 0;

  for (const r of rows) {
    const pred = predictMlGame(r.features);
    maxMarginDiff = Math.max(maxMarginDiff, Math.abs(pred.mlHomeMarginRaw - r.py_margin));
    maxProbDiff = Math.max(maxProbDiff, Math.abs(pred.mlWinProbHome - r.py_prob));

    const contribSum = Object.values(pred.featureContributions).reduce((a, b) => a + b, 0);
    maxContribSumDiff = Math.max(maxContribSumDiff, Math.abs(contribSum - pred.mlHomeMarginRaw));

    // Neutral-site anti-symmetry check: zero is_home_site, negate every other feature
    const ab = { ...r.features, is_home_site: 0 } as MlGameFeatures;
    const ba = {} as MlGameFeatures;
    for (const k of Object.keys(ML_RAW_WEIGHTS) as MlFeatureName[]) {
      ba[k] = k === 'is_home_site' ? 0 : -ab[k];
    }
    const pAB = predictMlGame(ab);
    const pBA = predictMlGame(ba);
    maxSymDiff = Math.max(maxSymDiff, Math.abs(pAB.mlHomeMarginRaw + pBA.mlHomeMarginRaw));
    maxProbSumDiff = Math.max(maxProbSumDiff, Math.abs(pAB.mlWinProbHome + pBA.mlWinProbHome - 1.0));
  }

  // Exact zero-game identity check
  const zeroFeat = {} as MlGameFeatures;
  for (const k of Object.keys(ML_RAW_WEIGHTS) as MlFeatureName[]) zeroFeat[k] = 0;
  const pZero = predictMlGame(zeroFeat);

  console.log(`Parity checked across ${rows.length} games:`);
  console.log(`  Max |TS_margin - PY_margin|:        ${maxMarginDiff.toExponential(3)}  (limit < 1e-6)`);
  console.log(`  Max |TS_prob - PY_prob|:            ${maxProbDiff.toExponential(3)}  (limit < 1e-6)`);
  console.log(`  Max |sum(contribs) - margin|:       ${maxContribSumDiff.toExponential(3)}  (limit < 1e-9)`);
  console.log(`  Max |p(A,B,N) + p(B,A,N)| margin:   ${maxSymDiff.toExponential(3)}  (limit < 1e-9)`);
  console.log(`  Max |prob(A,B,N)+prob(B,A,N)-1|:    ${maxProbSumDiff.toExponential(3)}  (limit < 1e-9)`);
  console.log(`  Identity (all 0, neutral):          margin=${pZero.mlHomeMarginRaw}, prob=${pZero.mlWinProbHome}`);

  if (
    maxMarginDiff >= 1e-6 ||
    maxProbDiff >= 1e-6 ||
    maxContribSumDiff >= 1e-9 ||
    maxSymDiff >= 1e-9 ||
    maxProbSumDiff >= 1e-9 ||
    pZero.mlHomeMarginRaw !== 0 ||
    pZero.mlWinProbHome !== 0.5
  ) {
    console.error('PARITY / SYMMETRY CHECK FAILED!');
    process.exit(1);
  }
  console.log('ALL PARITY & ANTI-SYMMETRY CHECKS PASSED!');
}

main();
