import ui from '@nuxt/ui/vite';
// Bundle the SDK TypeScript preset for the Vite configuration loader.
import { webKitNuxtUiOptions } from './node_modules/@novelia/web-kit/src/ui/nuxt-ui';
import { storageBootstrapPlugin } from './storageBootstrap';
import vue from '@vitejs/plugin-vue';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { ProxyAgent } from 'proxy-agent';
import Sonda from 'sonda/vite';
import AutoImport from 'unplugin-auto-import/vite';
import type { UserConfig } from 'vite';
import { loadEnv } from 'vite';
import { defineConfig } from 'vite-plus';
const envDirectory = fileURLToPath(new URL('.', import.meta.url));

function resolveGitCommit(env: Record<string, string>) {
  const injectedCommit =
    env.VITE_COMMIT_SHA ||
    process.env.VITE_COMMIT_SHA ||
    process.env.GIT_COMMIT ||
    process.env.GITHUB_SHA;
  if (injectedCommit) return injectedCommit;

  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: envDirectory,
      encoding: 'utf8',
    }).trim();
  } catch (error) {
    // Some restricted build environments return the command output together
    // with an execution error. The resolved hash is still safe to use.
    const stdout = (error as { stdout?: string | Buffer }).stdout;
    return stdout?.toString().trim() || 'unknown';
  }
}

function setupRemoteAuthProxy(config: UserConfig) {
  const AuthUrl = 'https://auth.kotoban.top';
  const proxy = config.server!.proxy!;

  // 解决 /api /api/v1/auth 代理冲突问题
  proxy['^/api(?!/v1/auth)'] = proxy['/api'];
  delete proxy['/api'];

  // 兼容旧接口路径
  proxy['/api/v1/auth'] = {
    target: AuthUrl,
    changeOrigin: true,
  };

  // 代理静态资源
  proxy['/auth-proxy/assets'] = {
    target: AuthUrl,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/auth-proxy\/assets/, '/assets'),
  };

  // 代理首页
  proxy['/auth-proxy'] = {
    target: AuthUrl,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/auth-proxy/, ''),
    selfHandleResponse: true,
    headers: {
      'accept-encoding': 'identity',
    },
    configure(proxy) {
      proxy.on('proxyRes', (proxyRes, _req, res) => {
        const chunks: Buffer[] = [];
        proxyRes.on('data', (chunk) => {
          chunks.push(chunk);
        });
        proxyRes.on('end', () => {
          const body = Buffer.concat(chunks)
            .toString()
            .replaceAll('/assets', '/auth-proxy/assets');

          res.statusCode = proxyRes.statusCode ?? 200;
          res.statusMessage = proxyRes.statusMessage ?? '';
          for (const [key, value] of Object.entries(proxyRes.headers)) {
            if (value !== undefined) {
              res.setHeader(key, value);
            }
          }
          res.removeHeader('content-length');
          res.end(body);
        });
      });
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, envDirectory, 'VITE_');
  const isServe = command === 'serve';
  const apiMode =
    (
      {
        'local-api': 'local',
        'native-api': 'native',
        'remote-api': 'remote',
      } as Record<string, string>
    )[mode] ??
    env.VITE_API_MODE ??
    'remote';
  if (!['remote', 'local', 'native'].includes(apiMode)) {
    throw new Error('VITE_API_MODE must be remote, local or native');
  }
  const apiUrl = (() => {
    if (apiMode === 'remote') {
      return 'https://books.kotoban.top';
    } else if (apiMode === 'local') {
      return 'http://localhost:80';
    } else if (apiMode === 'native') {
      return 'http://localhost:8081';
    }
    return 'https://books.kotoban.top';
  })();
  const enableSonda = env.VITE_ENABLE_SONDA === 'true';
  const buildInfo = {
    gitCommit: resolveGitCommit(env),
    gitRepository:
      env.VITE_GIT_REPOSITORY ||
      process.env.VITE_GIT_REPOSITORY ||
      process.env.GIT_REPOSITORY ||
      'dekkmarsvin/auto-novel',
    buildTime:
      env.VITE_BUILD_TIME ||
      process.env.VITE_BUILD_TIME ||
      new Date().toISOString(),
  };

  const config: UserConfig = {
    define: {
      'import.meta.env.VITE_API_MODE': JSON.stringify(apiMode),
      __BUILD_TIME__: JSON.stringify(buildInfo.buildTime),
      __COMMIT_SHA__: JSON.stringify(buildInfo.gitCommit),
      __GIT_REPOSITORY__: JSON.stringify(buildInfo.gitRepository),
    },
    optimizeDeps: {
      // web-kit 发布 Vue 源码，避免预构建与 SFC 分别创建注入标识和单例。
      exclude: ['@novelia/web-kit'],
    },
    build: {
      target: ['es2015'],
      cssCodeSplit: false,
      rolldownOptions: {
        preserveEntrySignatures: false,
        output: {
          strictExecutionOrder: true,
          codeSplitting: {
            includeDependenciesRecursively: false,
            groups: [
              {
                name: 'web-kit',
                test: /\/node_modules\/@novelia\/web-kit\//,
              },
              {
                name: 'dep-pi',
                test: /\/node_modules\/(?:@earendil-works\/pi-ai|@anthropic-ai\/sdk|openai)\//,
              },
              {
                name: 'dep-zip',
                test: /\/node_modules\/@zip\.js\//,
              },
              {
                name: 'dep-opencc',
                test: /\/node_modules\/opencc-js\//,
              },
              {
                name: 'vendor',
                test: /node_modules/,
              },
            ],
          },
        },
      },
    },
    server: {
      allowedHosts: true,
      proxy: {
        '/api': {
          target: apiUrl,
          changeOrigin: true,
          rewrite:
            apiMode === 'native'
              ? (path: string) => path.replace(/^\/api/, '')
              : undefined,
          bypass: (req, _res, _options) => {
            if (
              apiMode === 'remote' &&
              req.url &&
              req.url.includes('/translate-v2/')
            ) {
              console.log('检测到小说章节翻译请求，已拦截');
              return false;
            }
          },
        },
        '/files-temp': {
          target: apiUrl,
          changeOrigin: true,
        },
        '/files-extra': {
          target: 'https://books.kotoban.top',
          changeOrigin: true,
        },
      },
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    plugins: [
      vue(),
      ui({
        ...webKitNuxtUiOptions,
        // 统一生成组件声明，避免两套组件自动导入插件互相覆盖。
        components: {
          dts: 'src/components.d.ts',
          dirs: ['src/**/components/**'],
        },
      }),
      storageBootstrapPlugin({ analytics: 'G-QD8MZ90XFJ' }),
      AutoImport({
        dts: 'src/auto-imports.d.ts',
        ignore: ['h'],
        imports: ['vue', 'vue-router', 'pinia'],
      }),
    ],
  };

  if (enableSonda) {
    config.build!.sourcemap = true;
    config.plugins!.push(
      Sonda({
        gzip: true,
        brotli: true,
        // detailed: true,
      }),
    );
  }

  if (isServe && apiMode === 'remote') {
    setupRemoteAuthProxy(config);
  }

  // Only remote development needs an outbound system proxy. Local credentials
  // must stay on the direct loopback API path.
  if (isServe && apiMode === 'remote') {
    const upstreamAgent = new ProxyAgent();
    for (const proxyConfig of Object.values(config.server!.proxy!)) {
      if (typeof proxyConfig === 'object') proxyConfig.agent = upstreamAgent;
    }
  }

  return config;
});
