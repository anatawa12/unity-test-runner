#!/bin/bash

# unexport related variables
export -n PROJECT_PATH ARTIFACTS_PATH CUSTOM_UNITY_PARAMETERS TEST_MODE COVERAGE_OPTIONS

test_failure=false

prepare_test_env() {
  echo "###########################"
  echo "# Test Environment Setup  #"
  echo "###########################"
  echo ""
  echo "Creating \"$ARTIFACTS_PATH\" if it does not exist."
  mkdir -p "$ARTIFACTS_PATH"
  echo ""
  echo "###########################"
  echo "#   Current Environment   #"
  echo "###########################"
  echo ""
  env | sed 's/=.*//'
  echo ""
  env
  echo ""
  echo "###########################"
  echo "#    Project Directory    #"
  echo "###########################"
  echo ""
  ls -la "$PROJECT_PATH"
  echo ""
}

prepare_license_client() {
  # starting license client proxy
  REQUEST="/tmp/Request-Unity-LicenseClient"
  SOCK1="/tmp/Unity-LicenseClient-$(whoami).sock"
  SOCK2="/tmp/Unity-LicenseClient-$(whoami)-notifications.sock"

  echo "Waiting for license client to start..."
  echo ""
  touch "$REQUEST";
  while ! [ -e "$SOCK1" ] || ! [ -e "$SOCK2" ]; do
    sleep 1
  done
  echo "License client has started!"
}

ensure_license_client_exits() {
  # starting license client proxy
  SOCK1="/tmp/Unity-LicenseClient-$(whoami).sock"
  SOCK2="/tmp/Unity-LicenseClient-$(whoami)-notifications.sock"

  echo "Waiting for license client to exit..."
  sleep 3
  if [ -e "$SOCK1" ] || [ -e "$SOCK2" ]; then
    echo "License client has Not exited after a while. We assume it's still running"
  else
    echo "License client has exited!"
  fi
}

run_platform_test() {
  local platform=$1
  echo ""
  echo "###########################"
  echo "#   Testing in $platform  #"
  echo "###########################"
  echo ""
  prepare_license_client
  echo ""

  # shellcheck disable=SC2086 # CUSTOM_UNITY_PARAMETERS is env supplied
  xvfb-run -ae /dev/stdout "${UNITY_EDITOR_PATH:-$UNITY_PATH/Editor/Unity}" \
    -batchmode \
    -logFile - \
    -projectPath "$PROJECT_PATH" \
    -coverageResultsPath "$ARTIFACTS_PATH/coverage" \
    -runTests \
    -testPlatform "$platform" \
    -testResults "$ARTIFACTS_PATH/$platform-results.xml" \
    -enableCodeCoverage \
    -debugCodeOptimization \
    -coverageOptions "$COVERAGE_OPTIONS" \
    $CUSTOM_UNITY_PARAMETERS \
    | tee "$ARTIFACTS_PATH/$platform.log"

  TEST_EXIT_CODE="${PIPESTATUS[0]}"

  # Display results
  if [ $TEST_EXIT_CODE -eq 0 ]; then
    echo "Run succeeded, no failures occurred";
  elif [ $TEST_EXIT_CODE -eq 2 ]; then
    echo "Run succeeded, some tests failed";
  elif [ $TEST_EXIT_CODE -eq 3 ]; then
    echo "Run failure (other failure)";
  else
    echo "Unexpected exit code $TEST_EXIT_CODE";
  fi

  if [ $TEST_EXIT_CODE -ne 0 ]; then
    test_failure=true
  fi

  echo ""
  echo "###########################"
  echo "#    $platform Results    #"
  echo "###########################"
  echo ""

  cat "$ARTIFACTS_PATH/$platform-results.xml"
}

prepare_test_env

# Hooks in the image. They are sourced so that they can export environment variables for Unity.
for hook in /etc/unity-test-runner/before-unity.d/*.sh; do
  [ -e "$hook" ] || continue
  echo "Running hook $hook"
  # Syntax errors are reported only as failure of the source command, which is ignored below
  bash -n "$hook" || exit 1
  # Without this trap, 'exit 0' in hooks would finish successfully without running tests
  trap 'echo "Hook $hook failed or exited" >&2; exit 1' EXIT
  # The ERR trap is used instead of 'set -e' to ignore failure of the source command itself,
  # which happens if the hook ends with a false condition like '[ ... ] && export ...'
  set -E
  trap '[ "${BASH_SOURCE[0]}" = "$0" ] || ((BASH_SUBSHELL)) || { echo "${BASH_SOURCE[0]}:$LINENO: failed: $BASH_COMMAND" >&2; exit 1; }' ERR
  # shellcheck disable=SC1090
  . "$hook"
  trap - ERR EXIT
  set +E
done

for platform in ${TEST_MODE//;/ }; do
  # no standalone support
  run_platform_test "$platform"
done

rm -rf /tmp/* /tmp/.*

if $test_failure; then
  exit 1
fi
