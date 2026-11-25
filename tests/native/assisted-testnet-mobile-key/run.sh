#!/usr/bin/env bash
set -euo pipefail

test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo_dir=$(cd -- "$test_dir/../../.." && pwd)
sources="$repo_dir/android/app/src/main/java/com/hexa_keeper"
cache=${KEEPER_ASSISTED_TESTNET_GRADLE_CACHE:-"${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"}
java_bin=${JAVA_HOME:+$JAVA_HOME/bin/}java
check_dir=$(mktemp -d "$test_dir/.check.XXXXXXXX")
trap 'rm -rf -- "$check_dir"' EXIT
export TMPDIR="$check_dir"

cached() {
  local file
  file=$(rg --files --hidden --no-ignore -g "$2" "$cache/$1")
  if [[ "$file" == *$'\n'* || ! -f "$file" ]]; then
    printf 'Expected one cached copy of %s\n' "$2" >&2
    exit 1
  fi
  printf '%s\n' "$file"
}

kotlin_version=2.0.21
compiler=$(cached org.jetbrains.kotlin/kotlin-compiler-embeddable "kotlin-compiler-embeddable-$kotlin_version.jar")
stdlib=$(cached org.jetbrains.kotlin/kotlin-stdlib "kotlin-stdlib-$kotlin_version.jar")
coroutines=$(cached org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm kotlinx-coroutines-core-jvm-1.6.4.jar)
trove=$(cached org.jetbrains.intellij.deps/trove4j trove4j-1.0.20200330.jar)
annotations=$(cached org.jetbrains/annotations annotations-13.0.jar)
compiler_classpath="$compiler:$stdlib:$coroutines:$trove:$annotations"

compile() {
  "$java_bin" -cp "$compiler_classpath" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
    -jvm-target 17 -no-stdlib -no-reflect "$@"
}

compile -classpath "$stdlib:$annotations" -d "$check_dir/store.jar" \
  "$sources/KeeperAssistedTestnetMobileKeyStore.kt" "$test_dir/KeeperAssistedTestnetMobileKeyStoreTest.kt"
"$java_bin" -Djava.io.tmpdir="$check_dir" -cp "$check_dir/store.jar:$stdlib" \
  com.hexa_keeper.KeeperAssistedTestnetMobileKeyStoreTestKt

if [[ ${1:-} == '--android-bridge-typecheck' ]]; then
  sdk=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
  if [[ -z "$sdk" || ! -f "$sdk/platforms/android-36/android.jar" ]]; then
    printf 'Android API 36 is unavailable\n' >&2
    exit 1
  fi
  react=$(cached com.facebook.react/react-android react-android-0.83.9-debug.aar)
  unzip -p "$react" classes.jar > "$check_dir/react-android.jar"
  cat > "$check_dir/BuildConfig.kt" <<'KOTLIN'
package io.hexawallet.keeper
object BuildConfig { const val IS_ASSISTED_TESTNET = true; const val KEEPER_ASSISTED_PROVISION_SHA256 = "" }
KOTLIN
  compile -classpath "$stdlib:$annotations:$sdk/platforms/android-36/android.jar:$check_dir/react-android.jar" \
    -d "$check_dir/bridge.jar" \
    "$sources/KeeperAssistedTestnetMobileKeyStore.kt" "$sources/KeeperAssistedTestnetMobileKeyPackage.kt" \
    "$check_dir/BuildConfig.kt"
  printf 'PASS Android bridge typecheck against API 36 and React Native 0.83.9\n'
fi
