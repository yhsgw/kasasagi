#!/bin/sh
# テスト用の MariaDB の証明書を作ってから起動する。鍵はコンテナの中だけにあり、コンテナと一緒に消える。
set -eu
name=mariadb-114
key="-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes"
mkdir -p /tmp/tls
cd /tmp/tls
{
  # shellcheck disable=SC2086 # オプションの並びなので、分けて渡す
  openssl req -x509 $key -days 2 -subj /CN=ca -keyout ca.key -out ca.pem
  # shellcheck disable=SC2086
  openssl req $key -subj "/CN=$name" -addext "subjectAltName=DNS:$name" -keyout server.key -out server.csr
  openssl x509 -req -in server.csr -CA ca.pem -CAkey ca.key -copy_extensions copy -days 2 -out server.pem
} 2>/dev/null
chown -R mysql /tmp/tls
exec docker-entrypoint.sh "$@"
