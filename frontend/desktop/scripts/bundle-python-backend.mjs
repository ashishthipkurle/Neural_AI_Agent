#!/usr/bin/env node
/**
 * Self-contained Python Backend Bundler for Shilpi Desktop.
 * Builds a frozen standalone `shilpi-backend` distribution using PyInstaller
 * (with fallback metadata validation / embedded Python wheel check) into
 * `desktop/resources/backend/` so packaged installers work on clean machines
 * without Node.js, Python, or Anaconda pre-installed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const currentFile =
    typeof __filename !== 'undefined' ? __filename : fileURLToPath(import.meta.url);
const desktopDir = path.resolve(path.dirname(currentFile), '..');
const repoRoot = path.resolve(desktopDir, '../..');
const defaultOutDir = path.join(desktopDir, 'resources', 'backend');

export function resolvePackagingPython(env = process.env, rootDir = repoRoot) {
    const candidates = [
        env.SHILPI_PYTHON_BIN?.trim(),
        env.PYTHON?.trim(),
        process.platform === 'win32'
            ? path.join(rootDir, '.venv', 'Scripts', 'python.exe')
            : path.join(rootDir, '.venv', 'bin', 'python'),
        'D:\\CLASS\\Artificial Intelligence\\Anaconda\\python.exe',
    ].filter(Boolean);

    for (const cand of candidates) {
        if (fs.existsSync(cand)) return cand;
    }
    return process.platform === 'win32' ? 'python' : 'python3';
}

export function buildPyInstallerArgs({
    rootDir = repoRoot,
    distDir = defaultOutDir,
    workDir = path.join(os.tmpdir(), 'shilpi-pyinstaller-work'),
    specDir = path.join(os.tmpdir(), 'shilpi-pyinstaller-spec'),
    name = 'shilpi-backend',
    installedMetadataPackages = ['fastapi'],
} = {}) {
    const backendRoot = fs.existsSync(path.join(rootDir, 'backend', 'agent', 'api_server.py'))
        ? path.join(rootDir, 'backend')
        : rootDir;
    const entryScript = path.join(backendRoot, 'agent', 'api_server.py');
    const hiddenImports = [
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.loops.asyncio',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.http.h11_impl',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.protocols.websockets.websockets_impl',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
        'fastapi',
        'pydantic',
        'starlette',
        'sqlite3',
        'websockets',
        'httpx',
        'numpy',
        'pandas',
        'scipy',
        'scipy.stats',
        'sklearn',
        'sklearn.ensemble',
        'sklearn.preprocessing',
        'matplotlib',
        'matplotlib.backends.backend_agg',
        'PIL',
        'PIL.Image',
        'onnxruntime',
        'yfinance',
        'curl_cffi',
        'bs4',
        'lxml',
        'requests',
        'psutil',
        'pytz',
        'dotenv',
        'markdown_it',
        'pydantic',
        'tradingagents',
        'langchain_core',
        'langchain_openai',
        'langchain_anthropic',
        'langchain_google_genai',
        'langgraph',
    ];
    const fullMl = process.env.SHILPI_BUNDLE_FULL_ML === '1';
    // Keep UI-toolkit/notebook/heavy-DL packages out unless SHILPI_BUNDLE_FULL_ML=1,
    // but retain scientific/ML/vision runtime packages imported by `agent.trading`.
    const excludes = [
        'tkinter',
        'PyQt5',
        'PyQt6',
        'PySide2',
        'PySide6',
        'wx',
        'gi',
        'IPython',
        'jupyter',
        'notebook',
        'nbconvert',
        'pytest',
        'debugpy',
        'pydevd',
        'traitlets',
        'tornado',
        'zmq',
        'sphinx',
        'docutils',
        'babel',
        'tables',
        'h5py',
        'qtpy',
        'fsspec',
        'distributed',
        'lz4',
        'numexpr',
        'opentelemetry',
        'seaborn',
        'spyder',
        'pylint',
        'mypy',
        'black',
        'bottleneck',
        ...(fullMl
            ? []
            : [
                  'torch',
                  'torchvision',
                  'torchaudio',
                  'tensorflow',
                  'tensorboard',
                  'keras',
                  'jax',
                  'pyarrow',
                  'numba',
                  'llvmlite',
                  'sympy',
                  'statsmodels',
                  'patsy',
                  'skimage',
                  'imageio',
                  'easyocr',
                  'shapely',
                  'pywt',
                  'plotly',
                  'panel',
                  'pyviz_comms',
                  'bokeh',
                  'altair',
                  'narwhals',
                  'intake',
                  'xyzservices',
                  'botocore',
                  'boto3',
                  'ultralytics',
                  'sentence_transformers',
                  'transformers',
                  'cv2',
                  'faiss',
                  'openpyxl',
                  'astropy',
                  'dask',
                  'xarray',
                  'jieba',
                  'grpc',
                  'mistune',
                  'tinycss2',
                  'sqlalchemy',
                  'pygame',
                  'chromadb',
                  'playwright',
                  'selenium',
                  'agent.tests',
                  'agent.vision',
                  'agent.voice',
                  'agent.skills.vision',
                  'agent.skills.voice',
                  'agent.skills.voice_call',
              ]),
    ];

    const collectStaticPyModules = (pkgName) => {
        const pkgDir = path.join(backendRoot, ...pkgName.split('.'));
        if (!fs.existsSync(pkgDir)) return [];
        const out = [pkgName];
        const walk = (dir, prefix) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                if (
                    entry.name.startsWith('.') ||
                    entry.name === '__pycache__' ||
                    entry.name === 'tests' ||
                    entry.name === 'training'
                ) {
                    continue;
                }
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    const sub = `${prefix}.${entry.name}`;
                    if (fs.existsSync(path.join(full, '__init__.py'))) {
                        out.push(sub);
                    }
                    walk(full, sub);
                } else if (entry.isFile() && entry.name.endsWith('.py') && entry.name !== '__init__.py') {
                    const mod = entry.name.slice(0, -3);
                    out.push(`${prefix}.${mod}`);
                }
            }
        };
        walk(pkgDir, pkgName);
        return out;
    };

    const staticCorePackages = [
        'agent.core',
        'agent.coding',
        'agent.workflow',
        'agent.security',
        'agent.safety',
        'agent.learning',
        'agent.graph',
        'agent.api',
        'agent.trading',
    ];

    if (!fullMl) {
        for (const pkg of staticCorePackages) {
            for (const mod of collectStaticPyModules(pkg)) {
                if (!hiddenImports.includes(mod)) hiddenImports.push(mod);
            }
        }
        for (const extraMod of [
            'agent.main',
            'agent.memory',
            'agent.memory.personal_memory',
            'agent.skills',
            'agent.skills.base_skill',
            'agent.skills.skill_loader',
            'agent.skills.skill_router',
            'agent.trading',
            'agent.trading.trading_api',
            'agent.trading.trading_events',
            'agent.trading.autonomous_loop',
        ]) {
            if (!hiddenImports.includes(extraMod)) hiddenImports.push(extraMod);
        }
    }

    const cleanCache = process.argv.includes('--clean') || process.env.SHILPI_PYINSTALLER_CLEAN === '1';
    const args = [
        '-m',
        'PyInstaller',
        '--noconfirm',
        ...(cleanCache ? ['--clean'] : []),
        '--onedir',
        '--console',
        '--noupx',
        '--name',
        name,
        '--distpath',
        distDir,
        '--workpath',
        workDir,
        '--specpath',
        specDir,
        '--paths',
        backendRoot,
    ];
    const localTaDir = path.join(backendRoot, 'libs', 'TradingAgents');
    if (fs.existsSync(localTaDir)) {
        args.push('--paths', localTaDir);
        const taPkgDir = path.join(localTaDir, 'tradingagents');
        if (fs.existsSync(taPkgDir)) {
            args.push('--add-data', `${taPkgDir}${path.delimiter}tradingagents`);
            args.push('--collect-submodules', 'tradingagents');
        }
    }
    if (fullMl) {
        args.push('--collect-submodules', 'agent');
    }
    const agentConfigDir = path.join(backendRoot, 'agent', 'config');
    if (fs.existsSync(agentConfigDir)) {
        args.push('--add-data', `${agentConfigDir}${path.delimiter}agent/config`);
    }
    const tradingModelsDir = path.join(backendRoot, 'agent', 'trading', 'models');
    if (fs.existsSync(tradingModelsDir)) {
        for (const f of fs.readdirSync(tradingModelsDir)) {
            if (/\.(onnx|json|ya?ml)$/i.test(f)) {
                args.push('--add-data', `${path.join(tradingModelsDir, f)}${path.delimiter}agent/trading/models`);
            }
        }
    }
    for (const metaPkg of installedMetadataPackages) {
        args.push('--copy-metadata', metaPkg);
    }
    for (const h of hiddenImports) {
        args.push('--hidden-import', h);
    }
    for (const ex of excludes) {
        args.push('--exclude-module', ex);
    }
    args.push(entryScript);
    return args;
}

export function detectInstalledMetadataPackages(
    pythonBin,
    candidates = [
        'fastapi',
        'uvicorn',
        'pydantic',
        'litellm',
        'httpx',
        'yfinance',
        'curl_cffi',
        'onnxruntime',
        'pandas',
        'scikit-learn',
        'scipy',
        'matplotlib',
        'langgraph',
        'langchain-core',
    ]
) {
    try {
        const probeCode = [
            'import importlib.metadata, json',
            `cands = ${JSON.stringify(candidates)}`,
            'found = []',
            'for p in cands:',
            '    try:',
            '        importlib.metadata.distribution(p)',
            '        found.append(p)',
            '    except Exception: pass',
            'print(json.dumps(found))',
        ].join('\n');
        const out = execFileSync(pythonBin, ['-c', probeCode], { encoding: 'utf8', timeout: 30000 }).trim();
        const parsed = JSON.parse(out);
        return Array.isArray(parsed) ? parsed : ['fastapi'];
    } catch {
        return [];
    }
}

export function runBundlePythonBackend(opts = {}) {
    const dryRun = Boolean(opts.dryRun);
    const outDir = opts.distDir || defaultOutDir;
    const pythonBin = resolvePackagingPython(process.env, repoRoot);

    fs.mkdirSync(outDir, { recursive: true });
    let pythonVersion = '';
    let pyinstallerVersion = '';

    try {
        pythonVersion = execFileSync(pythonBin, ['--version'], {
            encoding: 'utf8',
            timeout: 30000,
        }).trim();
    } catch (err) {
        throw new Error(`Python interpreter unavailable at "${pythonBin}": ${err.message}`);
    }

    try {
        pyinstallerVersion = execFileSync(pythonBin, ['-m', 'PyInstaller', '--version'], {
            encoding: 'utf8',
            timeout: 30000,
        }).trim();
    } catch (err) {
        throw new Error(
            `PyInstaller unavailable in ${pythonBin} (${err.message}). Install it with: "${pythonBin}" -m pip install pyinstaller`
        );
    }

    const exeName = process.platform === 'win32' ? 'shilpi-backend.exe' : 'shilpi-backend';
    const expectedExe = path.join(outDir, 'shilpi-backend', exeName);
    const installedMetadataPackages = detectInstalledMetadataPackages(pythonBin);
    const pyArgs = buildPyInstallerArgs({ distDir: outDir, installedMetadataPackages });

    if (dryRun) {
        return {
            ok: true,
            dryRun: true,
            pythonBin,
            pythonVersion,
            pyinstallerVersion,
            expectedExe,
            args: pyArgs,
        };
    }

    console.log(`[bundle-python] Building self-contained backend with ${pythonVersion} / PyInstaller ${pyinstallerVersion}...`);
    execFileSync(pythonBin, pyArgs, {
        cwd: repoRoot,
        env: {
            ...process.env,
            HF_HUB_OFFLINE: '1',
            TRANSFORMERS_OFFLINE: '1',
            NO_PROXY: '*',
        },
        stdio: 'inherit',
    });

    if (!fs.existsSync(expectedExe)) {
        throw new Error(`Expected frozen backend executable not produced at ${expectedExe}`);
    }

    const manifest = {
        mode: 'pyinstaller-onedir',
        executable: path.relative(desktopDir, expectedExe).replace(/\\/g, '/'),
        pythonVersion,
        pyinstallerVersion,
        builtAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(outDir, 'bundle-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    console.log(`[bundle-python] Built standalone backend: ${expectedExe}`);
    return { ok: true, dryRun: false, expectedExe, manifest };
}

const isCli =
    typeof process !== 'undefined' &&
    Boolean(process.argv[1]) &&
    /bundle-python-backend\.m?js$/i.test(process.argv[1]) &&
    path.resolve(process.argv[1]) === path.resolve(currentFile);
if (isCli) {
    const dryRun = process.argv.includes('--dry-run') || process.argv.includes('--check');
    try {
        const res = runBundlePythonBackend({ dryRun });
        if (dryRun) {
            console.log(JSON.stringify(res, null, 2));
        }
    } catch (err) {
        console.error(`[bundle-python] Failed:`, err.message);
        process.exit(1);
    }
}
