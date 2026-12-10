import { resolve } from 'path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
    main: {
        plugins: [externalizeDepsPlugin({ exclude: ['@opencode-ai/sdk'] })],
        build: {
            rollupOptions: {
                external: ['electron']
            }
        }
    },
    preload: {
        plugins: [externalizeDepsPlugin()],
        build: {
            rollupOptions: {
                external: ['electron']
            }
        }
    },
    renderer: {
        server: {
            port: 5173
        },
        resolve: {
            alias: {
                '@renderer': resolve('src/renderer/src'),
                '@': resolve('src/renderer/src')
            }
        },
        optimizeDeps: {
            exclude: ['monaco-editor', '@monaco-editor/react']
        },
        worker: {
            format: 'es'
        },
        build: {
            chunkSizeWarningLimit: 3500,
            rollupOptions: {
                output: {
                    manualChunks(id) {
                        const norm = id.replace(/\\/g, '/')
                        if (!norm.includes('/node_modules/')) return undefined
                        if (norm.includes('/monaco-editor/') || norm.includes('/@monaco-editor/')) {
                            return 'vendor-monaco'
                        }
                        if (norm.includes('/three/')) {
                            return 'vendor-three'
                        }
                        if (norm.includes('/xterm/') || norm.includes('/xterm-addon-')) {
                            return 'vendor-xterm'
                        }
                        if (
                            norm.includes('/react-markdown/') ||
                            norm.includes('/remark-') ||
                            norm.includes('/rehype-') ||
                            norm.includes('/unified/') ||
                            norm.includes('/mdast-') ||
                            norm.includes('/micromark')
                        ) {
                            return 'vendor-markdown'
                        }
                        if (
                            norm.includes('/lucide-react/') ||
                            norm.includes('/framer-motion/') ||
                            norm.includes('/lightweight-charts/') ||
                            norm.includes('/@radix-ui/')
                        ) {
                            return 'vendor-ui'
                        }
                        if (
                            norm.includes('/react/') ||
                            norm.includes('/react-dom/') ||
                            norm.includes('/react-router-dom/') ||
                            norm.includes('/scheduler/') ||
                            norm.includes('/zustand/')
                        ) {
                            return 'vendor-react'
                        }
                        return undefined
                    }
                }
            }
        },
        plugins: [react()]
    }
})
