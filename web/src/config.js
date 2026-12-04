// one place for every address and link. empty = not shown (never a placeholder link).
export const CLUSTER = import.meta.env.VITE_CLUSTER ?? 'devnet'
export const API = import.meta.env.VITE_API ?? 'http://localhost:8787'
export const PROGRAM_ID = import.meta.env.VITE_PROGRAM_ID ?? '9ovbtcTsP69s3hWSX8JieT7mQH9HsxHpq9qPAzCt1LBn'
export const CONFIG = import.meta.env.VITE_CONFIG ?? '2yCq2He1dp4uTvngHrnogiW2qFk2qew2LH51m8ggnUVp'
export const ADMIN = import.meta.env.VITE_ADMIN ?? 'Fh1afMKhr1RDZE2ASmL1cbt6zCGfgakpBZukAK8pBP55'
export const REPO = import.meta.env.VITE_REPO ?? 'https://github.com/qedtech-lab/qed'   // the public repo
export const X_URL = import.meta.env.VITE_X ?? 'https://x.com/qeddotfun'     // the project's x account
export const CA = import.meta.env.VITE_CA ?? '6yWWbXRuAQn1ctw6SrSqcQAM4VJfNukbr1EPL7ZBMAHg'       // $QED, once launched
export const UPLOAD = import.meta.env.VITE_UPLOAD ?? '/api/upload'

export const solscan = (kind, id) =>
  `https://solscan.io/${kind}/${id}${CLUSTER === 'devnet' ? '?cluster=devnet' : ''}`
