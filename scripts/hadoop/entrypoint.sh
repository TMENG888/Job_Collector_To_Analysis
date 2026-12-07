#!/bin/bash
set -euo pipefail
export HADOOP_HOME="${HADOOP_HOME:-/opt/hadoop}"
export HADOOP_CONF_DIR=/tmp/career-hadoop-conf
mkdir -p "$HADOOP_CONF_DIR" /var/data
if [ -f "$HADOOP_HOME/etc/hadoop/log4j.properties" ]; then
  cp "$HADOOP_HOME/etc/hadoop/log4j.properties" "$HADOOP_CONF_DIR/"
fi
cat > "$HADOOP_CONF_DIR/core-site.xml" <<'XML'
<configuration>
  <property><name>fs.defaultFS</name><value>hdfs://namenode:9000</value></property>
</configuration>
XML
cat > "$HADOOP_CONF_DIR/hdfs-site.xml" <<'XML'
<configuration>
  <property><name>dfs.replication</name><value>1</value></property>
  <property><name>dfs.permissions.enabled</name><value>false</value></property>
  <property><name>dfs.namenode.name.dir</name><value>file:///var/data/name</value></property>
  <property><name>dfs.datanode.data.dir</name><value>file:///var/data/data</value></property>
  <property><name>dfs.namenode.rpc-address</name><value>namenode:9000</value></property>
  <property><name>dfs.namenode.http-address</name><value>0.0.0.0:9870</value></property>
  <property><name>dfs.datanode.hostname</name><value>datanode</value></property>
  <property><name>dfs.client.use.datanode.hostname</name><value>true</value></property>
  <property><name>dfs.datanode.use.datanode.hostname</name><value>true</value></property>
  <property><name>dfs.namenode.datanode.registration.ip-hostname-check</name><value>false</value></property>
</configuration>
XML
if [ "$1" = namenode ]; then
  if [ ! -f /var/data/name/current/VERSION ]; then
    hdfs namenode -format -nonInteractive career-jobs
  fi
  exec hdfs namenode
fi
exec hdfs datanode
