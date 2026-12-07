"""Validate incremental normalized job facts and persist them before serving.

Normalization uses the same versioned Node rules as historical DWD. Spark
validates identity, hash and JSON fields, deduplicates and publishes Parquet.
No model API calls and no writes to the source jobs database.
"""
import argparse
import json
from pathlib import Path
from pyspark.sql import SparkSession, functions as F, types as T

parser = argparse.ArgumentParser()
parser.add_argument("--batch", required=True)
args = parser.parse_args()
if not args.batch.replace("-", "").isalnum():
    raise ValueError("invalid batch")
base = Path("/transfer/query-increments") / args.batch
spark = SparkSession.builder.appName("career-incremental-query-facts").getOrCreate()
spark.sparkContext.setLogLevel("WARN")
schema = T.StructType([T.StructField(k, T.StringType(), False) for k in ("job_key", "content_hash", "rules_hash", "data")])
try:
    frame = spark.read.schema(schema).json(str(base / "input.jsonl"))
    frame = (frame.withColumn("experience_group", F.get_json_object("data", "$.experience_group"))
             .withColumn("employment_tags", F.from_json(F.get_json_object("data", "$.employment_tags"), T.ArrayType(T.StringType()))))
    allowed = F.array(*[F.lit(v) for v in ["全职", "兼职/临时", "实习", "应届", "未明确"]])
    dimensions_valid = (F.col("experience_group").isin("1年以内", "1-3年", "3-5年", "5-10年", "10年以上", "经验不限", "未明确")
                        & (F.size("employment_tags") > 0)
                        & (F.size(F.array_except("employment_tags", allowed)) == 0)
                        & (F.size(F.array_distinct("employment_tags")) == F.size("employment_tags"))
                        & (~F.array_contains("employment_tags", "未明确") | (F.size("employment_tags") == 1)))
    if frame.filter(dimensions_valid).count() != frame.count():
        raise ValueError("experience/employment dimension contract failed")
    valid = frame.filter(F.col("job_key").isNotNull() & (F.length("job_key") > 0) & F.col("content_hash").rlike("^[a-f0-9]{64}$") & F.col("rules_hash").rlike("^[a-f0-9]{64}$") & F.get_json_object("data", "$.province").isNotNull())
    count = frame.count()
    if valid.count() != count:
        raise ValueError("incremental facts failed validation")
    facts = valid.dropDuplicates(["job_key", "content_hash", "rules_hash"])
    # Batch names are immutable. Partial writes have no local _SUCCESS and are
    # never made visible by the Node serving transaction.
    facts.write.mode("errorifexists").parquet(f"hdfs://namenode:9000/career/query-facts/batch_id={args.batch}")
    facts.coalesce(1).write.mode("errorifexists").json(str(base / "ads"))
    (base / "metrics.json").write_text(json.dumps({"batch": args.batch, "input": count, "output": facts.count(), "engine": "hdfs-spark"}), encoding="utf-8")
finally:
    spark.stop()
