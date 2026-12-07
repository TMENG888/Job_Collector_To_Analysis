"""HDFS ODS -> validated DWD Parquet -> DWS + ADS, single-machine Spark proof."""
import argparse
import json
from pathlib import Path
from pyspark.sql import SparkSession, functions as F
from pyspark.sql.types import StructType, StructField, StringType

parser = argparse.ArgumentParser()
parser.add_argument('--batch', required=True)
args = parser.parse_args()
batch = args.batch
if not all(c.isalnum() or c in '-TZ' for c in batch):
    raise ValueError('Invalid batch id')
transfer = Path('/transfer') / batch
manifest = json.loads((transfer / 'manifest.json').read_text())
rules = json.loads((transfer / 'rules.json').read_text())
if manifest['batch_id'] != batch or rules['rows'] != manifest['files']['jobs']['rows']:
    raise ValueError('Manifest mismatch')
spark = (SparkSession.builder.appName('career-sqlite-' + batch)
         .config('spark.hadoop.fs.defaultFS', 'hdfs://namenode:9000')
         .config('spark.hadoop.dfs.client.use.datanode.hostname', 'true')
         .config('spark.hadoop.dfs.replication', '1')
         .config('spark.sql.shuffle.partitions', '4')
         .config('spark.sql.session.timeZone', 'UTC').getOrCreate())
spark.sparkContext.setLogLevel('WARN')
try:
    source = 'hdfs://namenode:9000/career/ods/batch_id=' + batch
    out = 'hdfs://namenode:9000/career/results/batch_id=' + batch
    schema = StructType([StructField(k, StringType(), True) for k in ['job_key','platform','job_id','content_hash','raw','observation','updated_at']])
    normal_schema = StructType([StructField(k, StringType(), True) for k in ['job_key','content_hash','normalized_json','rules_hash']])
    originals = spark.read.schema(schema).json(source + '/jobs.jsonl.gz')
    normalized = spark.read.schema(normal_schema).json(source + '/' + rules['file'])
    incoming = originals.join(normalized,['job_key','content_hash'],'left')
    invalid = incoming.filter(F.col('job_key').isNull() | F.col('raw').isNull() | F.col('normalized_json').isNull()
                              | ~F.col('content_hash').eqNullSafe(F.sha2('raw', 256))
                              | ~F.col('rules_hash').eqNullSafe(F.lit(rules['hash']))
                              | ~F.col('platform').eqNullSafe(F.get_json_object('raw', '$.platform'))
                              | ~F.col('job_id').eqNullSafe(F.get_json_object('raw', '$.job_id')))
    rejected = invalid.count()
    count = incoming.count()
    distinct = incoming.select('job_key').distinct().count()
    if rejected or count != manifest['files']['jobs']['rows'] or distinct != count:
        invalid.write.mode('errorifexists').json(out + '/quarantine')
        raise ValueError('ODS identity/hash/count validation failed; publication blocked')
    dwd = incoming.withColumn('batch_id', F.lit(batch)).withColumn('source_revision', F.lit(manifest['source_revision']))
    for name, field in [('province','province'),('education','education'),('experience','experience'),('company_size','company_size')]:
        dwd = dwd.withColumn(name, F.get_json_object('normalized_json', '$.fields.' + field))
    dwd = (dwd.withColumn('salary_midpoint_k', F.get_json_object('normalized_json', '$.fields.salary_midpoint_k').cast('double'))
           .withColumn('salary_usable', F.get_json_object('normalized_json', '$.usability.salary').cast('boolean'))
           .withColumn('input_usable', F.get_json_object('normalized_json', '$.usability.input').cast('boolean')))
    from pyspark.sql.types import ArrayType
    dwd = (dwd.withColumn('experience_group', F.get_json_object('normalized_json', '$.fields.experience_group'))
           .withColumn('employment_tags', F.from_json(F.get_json_object('normalized_json', '$.fields.employment_tags'), ArrayType(StringType()))))
    valid_dimensions = (F.col('experience_group').isin('1年以内','1-3年','3-5年','5-10年','10年以上','经验不限','未明确')
                        & (F.size('employment_tags') > 0)
                        & (F.size(F.array_except('employment_tags', F.array(*[F.lit(v) for v in ['全职','兼职/临时','实习','应届','未明确']]))) == 0)
                        & (F.size(F.array_distinct('employment_tags')) == F.size('employment_tags'))
                        & (~F.array_contains('employment_tags','未明确') | (F.size('employment_tags') == 1)))
    if dwd.filter(valid_dimensions).count() != count:
        raise ValueError('DWD experience/employment contract failed')
    dwd.repartition(4).write.mode('errorifexists').partitionBy('platform').parquet(out + '/dwd')
    checked = spark.read.parquet(out + '/dwd')
    if checked.count() != count:
        raise ValueError('DWD round trip count mismatch')
    # Output comes back from the stored Parquet, not directly from the SQLite export.
    checked.select('job_key','platform','job_id','content_hash','raw','observation','updated_at').coalesce(2).write.mode('errorifexists').option('compression','gzip').json(out + '/ads')
    checked.groupBy('platform','province','education','experience').agg(
        F.count('*').alias('jobs'),
        F.sum(F.when(F.col('salary_usable'), 1).otherwise(0)).alias('salary_samples'),
        F.avg(F.when(F.col('salary_usable'), F.col('salary_midpoint_k'))).alias('mean_salary_k'),
        F.expr('percentile_approx(IF(salary_usable,salary_midpoint_k,NULL),array(0.25,0.5,0.75),10000)').alias('salary_p25_p50_p75_k')
    ).coalesce(1).write.mode('errorifexists').json(out + '/dws')
    metrics = {'batch_id':batch,'jobs':count,'rejected':rejected,'rules_hash':rules['hash'],
               'salary_usable':checked.filter('salary_usable').count(), 'input_usable':checked.filter('input_usable').count(),
               'spark_version':spark.version,'master':spark.sparkContext.master,'storage':'HDFS','dwd_format':'parquet',
               'source_revision':manifest['source_revision'],'hdfs_result':out}
    (transfer / 'metrics.json').write_text(json.dumps(metrics,ensure_ascii=False),encoding='utf-8')
    print(json.dumps(metrics),flush=True)
finally:
    spark.stop()
