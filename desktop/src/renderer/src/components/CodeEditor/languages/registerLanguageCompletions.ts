import type * as MonacoType from 'monaco-editor';

let registered = false;

interface RawCompletion {
    label: string;
    kind: 'keyword' | 'function' | 'snippet' | 'type' | 'variable' | 'constant';
    detail?: string;
    documentation?: string;
    insertText?: string;
    isSnippet?: boolean;
}

// ----------------------------------------------------
// C & C++ Language Completions
// ----------------------------------------------------
const C_COMPLETIONS: RawCompletion[] = [
    // Preprocessor
    { label: '#include <stdio.h>', kind: 'snippet', detail: 'Standard I/O header', insertText: '#include <stdio.h>\n' },
    { label: '#include <stdlib.h>', kind: 'snippet', detail: 'Standard Library header', insertText: '#include <stdlib.h>\n' },
    { label: '#include <string.h>', kind: 'snippet', detail: 'String manipulation header', insertText: '#include <string.h>\n' },
    { label: '#include <math.h>', kind: 'snippet', detail: 'Math functions header', insertText: '#include <math.h>\n' },
    { label: '#include <stdbool.h>', kind: 'snippet', detail: 'Boolean type header', insertText: '#include <stdbool.h>\n' },
    { label: '#include <stdint.h>', kind: 'snippet', detail: 'Fixed-width integers', insertText: '#include <stdint.h>\n' },
    { label: '#define', kind: 'snippet', detail: 'Macro definition', insertText: '#define ${1:NAME} ${2:VALUE}', isSnippet: true },
    { label: '#ifdef', kind: 'snippet', detail: 'Conditional compilation', insertText: '#ifdef ${1:MACRO}\n\t${2}\n#endif', isSnippet: true },
    { label: '#ifndef', kind: 'snippet', detail: 'Header guard', insertText: '#ifndef ${1:HEADER_H}\n#define ${1:HEADER_H}\n\n${2}\n\n#endif /* ${1:HEADER_H} */', isSnippet: true },

    // Core Keywords & Types
    { label: 'int', kind: 'type', detail: 'Integer type (typically 32-bit)' },
    { label: 'char', kind: 'type', detail: 'Character type (8-bit)' },
    { label: 'float', kind: 'type', detail: 'Single-precision floating point' },
    { label: 'double', kind: 'type', detail: 'Double-precision floating point' },
    { label: 'void', kind: 'type', detail: 'Type representing absence of value' },
    { label: 'bool', kind: 'type', detail: 'Boolean type (true or false)' },
    { label: 'size_t', kind: 'type', detail: 'Unsigned size integer type' },
    { label: 'int8_t', kind: 'type', detail: 'Signed 8-bit integer' },
    { label: 'int16_t', kind: 'type', detail: 'Signed 16-bit integer' },
    { label: 'int32_t', kind: 'type', detail: 'Signed 32-bit integer' },
    { label: 'int64_t', kind: 'type', detail: 'Signed 64-bit integer' },
    { label: 'uint8_t', kind: 'type', detail: 'Unsigned 8-bit integer' },
    { label: 'uint16_t', kind: 'type', detail: 'Unsigned 16-bit integer' },
    { label: 'uint32_t', kind: 'type', detail: 'Unsigned 32-bit integer' },
    { label: 'uint64_t', kind: 'type', detail: 'Unsigned 64-bit integer' },
    { label: 'short', kind: 'keyword', detail: 'Short integer' },
    { label: 'long', kind: 'keyword', detail: 'Long integer' },
    { label: 'signed', kind: 'keyword', detail: 'Signed modifier' },
    { label: 'unsigned', kind: 'keyword', detail: 'Unsigned modifier' },
    { label: 'const', kind: 'keyword', detail: 'Constant variable modifier' },
    { label: 'static', kind: 'keyword', detail: 'Static storage duration' },
    { label: 'struct', kind: 'keyword', detail: 'Structure declaration' },
    { label: 'union', kind: 'keyword', detail: 'Union declaration' },
    { label: 'enum', kind: 'keyword', detail: 'Enumeration declaration' },
    { label: 'typedef', kind: 'keyword', detail: 'Type definition alias' },
    { label: 'sizeof', kind: 'function', detail: 'Compile-time type size operator' },
    { label: 'return', kind: 'keyword', detail: 'Return from function' },
    { label: 'auto', kind: 'keyword', detail: 'Automatic storage duration' },
    { label: 'break', kind: 'keyword', detail: 'Break from loop or switch' },
    { label: 'case', kind: 'keyword', detail: 'Switch case branch' },
    { label: 'continue', kind: 'keyword', detail: 'Skip to next loop iteration' },
    { label: 'default', kind: 'keyword', detail: 'Switch default branch' },
    { label: 'do', kind: 'keyword', detail: 'Do-while loop' },
    { label: 'else', kind: 'keyword', detail: 'Else branch' },
    { label: 'extern', kind: 'keyword', detail: 'External linkage' },
    { label: 'for', kind: 'keyword', detail: 'For loop' },
    { label: 'goto', kind: 'keyword', detail: 'Jump statement' },
    { label: 'if', kind: 'keyword', detail: 'Conditional branch' },
    { label: 'inline', kind: 'keyword', detail: 'Inline function hint' },
    { label: 'register', kind: 'keyword', detail: 'Register storage hint' },
    { label: 'switch', kind: 'keyword', detail: 'Switch statement' },
    { label: 'volatile', kind: 'keyword', detail: 'Volatile variable modifier' },
    { label: 'while', kind: 'keyword', detail: 'While loop' },
    { label: 'NULL', kind: 'constant', detail: 'Null pointer constant ((void*)0)' },
    { label: 'true', kind: 'constant', detail: 'Boolean true (1)' },
    { label: 'false', kind: 'constant', detail: 'Boolean false (0)' },

    // Standard I/O & Memory Functions
    { label: 'printf', kind: 'function', detail: 'int printf(const char *format, ...)', insertText: 'printf("${1:%s}\\n", ${2});', isSnippet: true },
    { label: 'scanf', kind: 'function', detail: 'int scanf(const char *format, ...)', insertText: 'scanf("${1:%d}", &${2:var});', isSnippet: true },
    { label: 'sprintf', kind: 'function', detail: 'int sprintf(char *str, const char *format, ...)' },
    { label: 'snprintf', kind: 'function', detail: 'int snprintf(char *str, size_t size, const char *format, ...)' },
    { label: 'fprintf', kind: 'function', detail: 'int fprintf(FILE *stream, const char *format, ...)' },
    { label: 'puts', kind: 'function', detail: 'int puts(const char *str)' },
    { label: 'malloc', kind: 'function', detail: 'void* malloc(size_t size)', insertText: 'malloc(${1:size});', isSnippet: true },
    { label: 'calloc', kind: 'function', detail: 'void* calloc(size_t num, size_t size)' },
    { label: 'realloc', kind: 'function', detail: 'void* realloc(void *ptr, size_t new_size)' },
    { label: 'free', kind: 'function', detail: 'void free(void *ptr)', insertText: 'free(${1:ptr});', isSnippet: true },
    { label: 'memcpy', kind: 'function', detail: 'void* memcpy(void *dest, const void *src, size_t n)' },
    { label: 'memset', kind: 'function', detail: 'void* memset(void *str, int c, size_t n)' },
    { label: 'strlen', kind: 'function', detail: 'size_t strlen(const char *str)' },
    { label: 'strcmp', kind: 'function', detail: 'int strcmp(const char *str1, const char *str2)' },
    { label: 'strcpy', kind: 'function', detail: 'char* strcpy(char *dest, const char *src)' },
    { label: 'atoi', kind: 'function', detail: 'int atoi(const char *str)' },
    { label: 'exit', kind: 'function', detail: 'void exit(int status)' },
    { label: 'fopen', kind: 'function', detail: 'FILE* fopen(const char *filename, const char *mode)' },
    { label: 'fclose', kind: 'function', detail: 'int fclose(FILE *stream)' },

    // Snippets
    {
        label: 'main',
        kind: 'snippet',
        detail: 'C main entry point',
        insertText: 'int main(int argc, char *argv[]) {\n\t${1:printf("Hello, World!\\\\n");}\n\treturn 0;\n}',
        isSnippet: true
    },
    {
        label: 'for loop',
        kind: 'snippet',
        detail: 'for (int i = 0; i < n; i++)',
        insertText: 'for (int ${1:i} = 0; ${1:i} < ${2:count}; ${1:i}++) {\n\t${3:/* code */}\n}',
        isSnippet: true
    },
    {
        label: 'while loop',
        kind: 'snippet',
        detail: 'while (condition) { ... }',
        insertText: 'while (${1:condition}) {\n\t${2:/* code */}\n}',
        isSnippet: true
    },
    {
        label: 'if statement',
        kind: 'snippet',
        detail: 'if (condition) { ... }',
        insertText: 'if (${1:condition}) {\n\t${2:/* code */}\n}',
        isSnippet: true
    },
    {
        label: 'if else',
        kind: 'snippet',
        detail: 'if (condition) { ... } else { ... }',
        insertText: 'if (${1:condition}) {\n\t${2:/* code */}\n} else {\n\t${3:/* code */}\n}',
        isSnippet: true
    },
    {
        label: 'struct definition',
        kind: 'snippet',
        detail: 'typedef struct { ... } Name_t;',
        insertText: 'typedef struct {\n\t${2:int id;}\n} ${1:Name_t};',
        isSnippet: true
    }
];

// ----------------------------------------------------
// Python Language Completions
// ----------------------------------------------------
const PYTHON_COMPLETIONS: RawCompletion[] = [
    // Keywords
    { label: 'def', kind: 'keyword', detail: 'Function definition', insertText: 'def ${1:name}(${2}):\n\t${3:pass}', isSnippet: true },
    { label: 'class', kind: 'keyword', detail: 'Class definition', insertText: 'class ${1:ClassName}:\n\tdef __init__(self${2}):\n\t\t${3:pass}', isSnippet: true },
    { label: 'import', kind: 'keyword', detail: 'Import module' },
    { label: 'from', kind: 'keyword', detail: 'From module import' },
    { label: 'return', kind: 'keyword', detail: 'Return from function' },
    { label: 'if', kind: 'keyword', detail: 'If conditional' },
    { label: 'elif', kind: 'keyword', detail: 'Else if branch' },
    { label: 'else', kind: 'keyword', detail: 'Else branch' },
    { label: 'for', kind: 'keyword', detail: 'For loop', insertText: 'for ${1:item} in ${2:iterable}:\n\t${3:pass}', isSnippet: true },
    { label: 'while', kind: 'keyword', detail: 'While loop', insertText: 'while ${1:condition}:\n\t${2:pass}', isSnippet: true },
    { label: 'try', kind: 'keyword', detail: 'Try-except block', insertText: 'try:\n\t${1:pass}\nexcept Exception as e:\n\t${2:print(e)}', isSnippet: true },
    { label: 'except', kind: 'keyword', detail: 'Exception handler' },
    { label: 'finally', kind: 'keyword', detail: 'Finally cleanup block' },
    { label: 'with', kind: 'keyword', detail: 'Context manager', insertText: 'with open(${1:"file.txt"}, ${2:"r"}) as f:\n\t${3:content = f.read()}', isSnippet: true },
    { label: 'yield', kind: 'keyword', detail: 'Yield generator value' },
    { label: 'lambda', kind: 'keyword', detail: 'Anonymous lambda function', insertText: 'lambda ${1:x}: ${2:x}', isSnippet: true },
    { label: 'pass', kind: 'keyword', detail: 'No-op statement' },
    { label: 'break', kind: 'keyword', detail: 'Break from loop' },
    { label: 'continue', kind: 'keyword', detail: 'Continue next iteration' },
    { label: 'raise', kind: 'keyword', detail: 'Raise an exception' },
    { label: 'assert', kind: 'keyword', detail: 'Assert expression is true' },
    { label: 'async', kind: 'keyword', detail: 'Asynchronous declaration' },
    { label: 'await', kind: 'keyword', detail: 'Await coroutine' },
    { label: 'True', kind: 'constant', detail: 'Boolean true' },
    { label: 'False', kind: 'constant', detail: 'Boolean false' },
    { label: 'None', kind: 'constant', detail: 'None object' },
    { label: 'self', kind: 'variable', detail: 'Instance reference in methods' },

    // Builtins
    { label: 'print', kind: 'function', detail: 'print(*values, sep=" ", end="\\n")', insertText: 'print(${1})', isSnippet: true },
    { label: 'len', kind: 'function', detail: 'len(s) -> integer' },
    { label: 'range', kind: 'function', detail: 'range(stop) or range(start, stop[, step])' },
    { label: 'enumerate', kind: 'function', detail: 'enumerate(iterable, start=0)' },
    { label: 'zip', kind: 'function', detail: 'zip(*iterables)' },
    { label: 'isinstance', kind: 'function', detail: 'isinstance(object, classinfo)' },
    { label: 'open', kind: 'function', detail: 'open(file, mode="r")' },
    { label: 'str', kind: 'type', detail: 'String type' },
    { label: 'int', kind: 'type', detail: 'Integer type' },
    { label: 'float', kind: 'type', detail: 'Floating point type' },
    { label: 'bool', kind: 'type', detail: 'Boolean type' },
    { label: 'list', kind: 'type', detail: 'List type' },
    { label: 'dict', kind: 'type', detail: 'Dictionary type' },
    { label: 'set', kind: 'type', detail: 'Set type' },
    { label: 'tuple', kind: 'type', detail: 'Tuple type' },

    // Snippets
    {
        label: 'if __name__ == "__main__":',
        kind: 'snippet',
        detail: 'Main execution block',
        insertText: 'if __name__ == "__main__":\n\t${1:main()}',
        isSnippet: true
    }
];

// ----------------------------------------------------
// Rust Language Completions
// ----------------------------------------------------
const RUST_COMPLETIONS: RawCompletion[] = [
    { label: 'fn', kind: 'keyword', detail: 'Function declaration', insertText: 'fn ${1:name}(${2}) -> ${3:()} {\n\t${4:todo!()}\n}', isSnippet: true },
    { label: 'let', kind: 'keyword', detail: 'Immutable variable binding', insertText: 'let ${1:var} = ${2:val};', isSnippet: true },
    { label: 'let mut', kind: 'keyword', detail: 'Mutable variable binding', insertText: 'let mut ${1:var} = ${2:val};', isSnippet: true },
    { label: 'struct', kind: 'keyword', detail: 'Struct definition', insertText: 'struct ${1:Name} {\n\t${2:field}: ${3:Type},\n}', isSnippet: true },
    { label: 'enum', kind: 'keyword', detail: 'Enum definition', insertText: 'enum ${1:Name} {\n\t${2:Variant},\n}', isSnippet: true },
    { label: 'impl', kind: 'keyword', detail: 'Implementation block', insertText: 'impl ${1:Name} {\n\t${2}\n}', isSnippet: true },
    { label: 'trait', kind: 'keyword', detail: 'Trait definition', insertText: 'trait ${1:Name} {\n\t${2}\n}', isSnippet: true },
    { label: 'match', kind: 'keyword', detail: 'Pattern matching', insertText: 'match ${1:expr} {\n\t${2:pat} => ${3:expr},\n}', isSnippet: true },
    { label: 'pub', kind: 'keyword', detail: 'Public visibility' },
    { label: 'use', kind: 'keyword', detail: 'Bring path into scope' },
    { label: 'println!', kind: 'function', detail: 'Print to stdout with newline', insertText: 'println!("${1:{}", ${2:val});', isSnippet: true },
    { label: 'eprintln!', kind: 'function', detail: 'Print to stderr with newline' },
    { label: 'format!', kind: 'function', detail: 'Format string into a String' },
    { label: 'vec!', kind: 'function', detail: 'Create a Vec' },
    { label: 'Option', kind: 'type', detail: 'Option<T> type (Some or None)' },
    { label: 'Result', kind: 'type', detail: 'Result<T, E> type (Ok or Err)' },
    { label: 'String', kind: 'type', detail: 'Growable UTF-8 string' },
    { label: 'Vec', kind: 'type', detail: 'Growable contiguous vector' },
    { label: 'Some', kind: 'constant', detail: 'Option variant containing value' },
    { label: 'None', kind: 'constant', detail: 'Option variant indicating absence' },
    { label: 'Ok', kind: 'constant', detail: 'Result variant indicating success' },
    { label: 'Err', kind: 'constant', detail: 'Result variant indicating error' },
    { label: 'main', kind: 'snippet', detail: 'Rust main entry point', insertText: 'fn main() {\n\t${1:println!("Hello, World!");}\n}', isSnippet: true }
];

// ----------------------------------------------------
// Go Language Completions
// ----------------------------------------------------
const GO_COMPLETIONS: RawCompletion[] = [
    { label: 'package', kind: 'keyword', detail: 'Package declaration', insertText: 'package ${1:main}\n', isSnippet: true },
    { label: 'import', kind: 'keyword', detail: 'Import package', insertText: 'import (\n\t"${1:fmt}"\n)', isSnippet: true },
    { label: 'func', kind: 'keyword', detail: 'Function declaration', insertText: 'func ${1:name}(${2}) ${3:error} {\n\t${4:return nil}\n}', isSnippet: true },
    { label: 'type struct', kind: 'snippet', detail: 'Struct declaration', insertText: 'type ${1:Name} struct {\n\t${2:Field} ${3:string}\n}', isSnippet: true },
    { label: 'type interface', kind: 'snippet', detail: 'Interface declaration', insertText: 'type ${1:Name} interface {\n\t${2:Method}() error\n}', isSnippet: true },
    { label: 'if err != nil', kind: 'snippet', detail: 'Error check snippet', insertText: 'if err != nil {\n\treturn ${1:err}\n}', isSnippet: true },
    { label: 'fmt.Println', kind: 'function', detail: 'fmt.Println(a ...any)', insertText: 'fmt.Println(${1})', isSnippet: true },
    { label: 'fmt.Printf', kind: 'function', detail: 'fmt.Printf(format string, a ...any)', insertText: 'fmt.Printf("${1:%v}\\n", ${2})', isSnippet: true },
    { label: 'make', kind: 'function', detail: 'make(t Type, size ...IntegerType)' },
    { label: 'append', kind: 'function', detail: 'append(slice []Type, elems ...Type)' },
    { label: 'len', kind: 'function', detail: 'len(v Type) int' },
    { label: 'nil', kind: 'constant', detail: 'Zero value for pointers, interfaces, channels, maps' },
    { label: 'main', kind: 'snippet', detail: 'Go main function', insertText: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("Hello, World!")\n}', isSnippet: true }
];

// ----------------------------------------------------
// Java Language Completions
// ----------------------------------------------------
const JAVA_COMPLETIONS: RawCompletion[] = [
    { label: 'public', kind: 'keyword', detail: 'Public access modifier' },
    { label: 'private', kind: 'keyword', detail: 'Private access modifier' },
    { label: 'protected', kind: 'keyword', detail: 'Protected access modifier' },
    { label: 'class', kind: 'keyword', detail: 'Class declaration', insertText: 'public class ${1:Name} {\n\t${2}\n}', isSnippet: true },
    { label: 'interface', kind: 'keyword', detail: 'Interface declaration' },
    { label: 'void', kind: 'type', detail: 'Void return type' },
    { label: 'static', kind: 'keyword', detail: 'Static member' },
    { label: 'final', kind: 'keyword', detail: 'Final immutable member' },
    { label: 'System.out.println', kind: 'function', detail: 'Print to console', insertText: 'System.out.println(${1});', isSnippet: true },
    { label: 'psvm', kind: 'snippet', detail: 'public static void main', insertText: 'public static void main(String[] args) {\n\t${1}\n}', isSnippet: true },
    { label: 'sout', kind: 'snippet', detail: 'System.out.println', insertText: 'System.out.println(${1});', isSnippet: true },
    { label: 'String', kind: 'type', detail: 'Java String class' },
    { label: 'List', kind: 'type', detail: 'java.util.List' },
    { label: 'ArrayList', kind: 'type', detail: 'java.util.ArrayList' },
    { label: 'Map', kind: 'type', detail: 'java.util.Map' },
    { label: 'HashMap', kind: 'type', detail: 'java.util.HashMap' }
];

// Map kind to Monaco completion kind
function getMonacoKind(kind: RawCompletion['kind'], monacoInstance: typeof MonacoType): MonacoType.languages.CompletionItemKind {
    switch (kind) {
        case 'keyword':
            return monacoInstance.languages.CompletionItemKind.Keyword;
        case 'function':
            return monacoInstance.languages.CompletionItemKind.Function;
        case 'snippet':
            return monacoInstance.languages.CompletionItemKind.Snippet;
        case 'type':
            return monacoInstance.languages.CompletionItemKind.Class;
        case 'variable':
            return monacoInstance.languages.CompletionItemKind.Variable;
        case 'constant':
            return monacoInstance.languages.CompletionItemKind.Constant;
        default:
            return monacoInstance.languages.CompletionItemKind.Text;
    }
}

function createProvider(
    completions: RawCompletion[],
    monacoInstance: typeof MonacoType
): MonacoType.languages.CompletionItemProvider {
    return {
        triggerCharacters: ['.', ':', '>', '#', '<', '"', '/', '$', '_', ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')],
        provideCompletionItems: (model, position) => {
            const wordInfo = model.getWordUntilPosition(position);
            const range: MonacoType.IRange = {
                startLineNumber: position.lineNumber,
                endLineNumber: position.lineNumber,
                startColumn: wordInfo.startColumn,
                endColumn: wordInfo.endColumn
            };

            const suggestions: MonacoType.languages.CompletionItem[] = completions.map(item => ({
                label: item.label,
                kind: getMonacoKind(item.kind, monacoInstance),
                detail: item.detail,
                documentation: item.documentation,
                insertText: item.insertText || item.label,
                insertTextRules: item.isSnippet
                    ? monacoInstance.languages.CompletionItemInsertTextRule.InsertAsSnippet
                    : undefined,
                range
            }));

            // Extract words defined in the current document for instant identifier recommendations
            try {
                const text = model.getValue();
                const wordMatches = text.match(/\b[a-zA-Z_][a-zA-Z0-9_]{1,}\b/g);
                if (wordMatches) {
                    const uniqueWords = new Set<string>();
                    const currentWord = wordInfo.word;
                    for (const w of wordMatches) {
                        if (w !== currentWord && w.length > 1 && !uniqueWords.has(w)) {
                            uniqueWords.add(w);
                            // Avoid duplicate if already in keyword list
                            if (!completions.some(c => c.label === w)) {
                                suggestions.push({
                                    label: w,
                                    kind: monacoInstance.languages.CompletionItemKind.Variable,
                                    detail: 'Document Symbol',
                                    insertText: w,
                                    range
                                });
                            }
                        }
                    }
                }
            } catch {}

            return { suggestions };
        }
    };
}

/**
 * Register rich completion item providers for non-TypeScript languages in Monaco.
 * This provides instant IntelliSense recommendations for C, C++, Python, Rust, Go, Java, etc.
 */
export function registerLanguageCompletions(monacoInstance: typeof MonacoType): void {
    if (registered) return;
    registered = true;

    try {
        // C and C++
        const cProvider = createProvider(C_COMPLETIONS, monacoInstance);
        monacoInstance.languages.registerCompletionItemProvider('c', cProvider);
        monacoInstance.languages.registerCompletionItemProvider('cpp', cProvider);

        // Python
        monacoInstance.languages.registerCompletionItemProvider('python', createProvider(PYTHON_COMPLETIONS, monacoInstance));

        // Rust
        monacoInstance.languages.registerCompletionItemProvider('rust', createProvider(RUST_COMPLETIONS, monacoInstance));

        // Go
        monacoInstance.languages.registerCompletionItemProvider('go', createProvider(GO_COMPLETIONS, monacoInstance));

        // Java
        monacoInstance.languages.registerCompletionItemProvider('java', createProvider(JAVA_COMPLETIONS, monacoInstance));

        // Fallback document-word completion provider for any other language (shell, html, css, etc.)
        const genericWordProvider: MonacoType.languages.CompletionItemProvider = {
            triggerCharacters: ['_', '$', ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')],
            provideCompletionItems: (model, position) => {
                const wordInfo = model.getWordUntilPosition(position);
                const range: MonacoType.IRange = {
                    startLineNumber: position.lineNumber,
                    endLineNumber: position.lineNumber,
                    startColumn: wordInfo.startColumn,
                    endColumn: wordInfo.endColumn
                };
                const text = model.getValue();
                const wordMatches = text.match(/\b[a-zA-Z_][a-zA-Z0-9_]{1,}\b/g) || [];
                const uniqueWords = new Set<string>();
                const currentWord = wordInfo.word;
                const suggestions: MonacoType.languages.CompletionItem[] = [];

                for (const w of wordMatches) {
                    if (w !== currentWord && w.length > 1 && !uniqueWords.has(w)) {
                        uniqueWords.add(w);
                        suggestions.push({
                            label: w,
                            kind: monacoInstance.languages.CompletionItemKind.Text,
                            detail: 'Word in File',
                            insertText: w,
                            range
                        });
                    }
                }
                return { suggestions };
            }
        };

        ['plaintext', 'shell', 'html', 'css', 'scss', 'sql', 'markdown', 'xml', 'yaml', 'csharp', 'php', 'ruby'].forEach(lang => {
            try {
                monacoInstance.languages.registerCompletionItemProvider(lang, genericWordProvider);
            } catch {}
        });

        console.log('[Monaco] Registered rich language completion item providers for C, C++, Python, Rust, Go, Java, and all document types.');
    } catch (err) {
        console.error('[Monaco] Failed to register language completions:', err);
    }
}
