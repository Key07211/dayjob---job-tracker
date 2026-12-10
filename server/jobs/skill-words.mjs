// 技能需求: the word list the skills page counts by (skills.mjs). One line per entry:
//   group | name as shown | more spellings, separated by ";" | flags
// The name is a spelling too. Flags: "c" = only as written (capitals and all), for names that are also ordinary
// words ("Spark", "Excel", "Snowflake"); "s" = a short name (R, C, Go) that counts only where it stands as a
// language: beside another language in a list, or before "programming", "language" and the like. A spelling that
// starts with "=" is matched only as written, one that starts with "~" in any case, whatever the entry's flags.
// Groups: languages, tools (data and cloud tools), methods (statistics and machine learning), engineering
// (engineering practice), business (business and people skills).
export const SKILL_GROUPS = ['languages', 'tools', 'methods', 'engineering', 'business', 'other'];

const LINES = `
languages|SQL|结构化查询语言
languages|Python|Python3;python 3
languages|R||s
languages|SAS||c
languages|Stata||c
languages|SPSS|IBM SPSS
languages|MATLAB|Matlab
languages|Julia||c
languages|Scala||c
languages|Java||c
languages|JavaScript|JS;ECMAScript|c
languages|TypeScript
languages|C||s
languages|C++|CPP
languages|C#|C sharp
languages|Go|Golang|s
languages|Rust||c
languages|Kotlin
languages|Swift||c
languages|Ruby||c
languages|PHP
languages|Perl||c
languages|Bash|shell scripting;shell scripts;Unix shell;PowerShell
languages|VBA|Excel VBA;Visual Basic
languages|HTML|HTML5
languages|CSS|CSS3
languages|Objective-C
languages|Haskell
languages|Dart||c
languages|Elixir||c
languages|Clojure
languages|F#
languages|Fortran
languages|Verilog
languages|VHDL
languages|Lua||c
languages|DAX|Data Analysis Expressions|c
languages|M language|Power Query M
languages|HiveQL|HQL
languages|PL/SQL
languages|T-SQL|TSQL;Transact-SQL
languages|Spark SQL|SparkSQL
languages|NoSQL
languages|Cypher||c
tools|Excel|Microsoft Excel;MS Excel;spreadsheets;~pivot tables;~pivot table;~VLOOKUP;~XLOOKUP|c
tools|Google Sheets
tools|Tableau
tools|Power BI|PowerBI;Microsoft Power BI
tools|Business intelligence|=BI;BI tools;商业智能
tools|Power Query|PowerQuery
tools|Streamlit
tools|Looker||c
tools|Looker Studio|Data Studio;Google Data Studio
tools|Qlik|QlikView;Qlik Sense
tools|MicroStrategy
tools|Alteryx
tools|Superset|Apache Superset|c
tools|Metabase
tools|Mode Analytics
tools|Sigma Computing
tools|Jupyter|Jupyter Notebook;Jupyter notebooks;JupyterLab
tools|RStudio|Posit
tools|Shiny|R Shiny|c
tools|pandas||c
tools|NumPy
tools|SciPy
tools|scikit-learn|sklearn;scikit learn
tools|statsmodels
tools|TensorFlow
tools|PyTorch
tools|Keras
tools|XGBoost
tools|LightGBM
tools|CatBoost
tools|Hugging Face|HuggingFace;transformers library
tools|LangChain
tools|LlamaIndex
tools|spaCy
tools|NLTK
tools|OpenCV
tools|Matplotlib
tools|Seaborn
tools|Plotly
tools|ggplot2|ggplot
tools|tidyverse|dplyr;tidyr
tools|D3.js|D3
tools|Polars||c
tools|Dask||c
tools|Spark|Apache Spark;PySpark|c
tools|Hadoop|HDFS;MapReduce
tools|Hive|Apache Hive|c
tools|Presto|Trino
tools|Kafka|Apache Kafka
tools|Flink|Apache Flink
tools|Airflow|Apache Airflow
tools|Dagster
tools|Prefect||c
tools|dbt|data build tool
tools|Fivetran
tools|Airbyte
tools|Stitch Data
tools|Informatica
tools|Talend
tools|SSIS
tools|SSRS
tools|SSAS
tools|Snowflake||c
tools|BigQuery|Google BigQuery
tools|Redshift|Amazon Redshift
tools|Databricks
tools|Delta Lake
tools|Apache Iceberg
tools|Synapse|Azure Synapse
tools|Azure Data Factory|ADF
tools|AWS Glue
tools|Athena|Amazon Athena|c
tools|Amazon EMR
tools|Kinesis
tools|Amazon S3|S3|c
tools|EC2||c
tools|AWS Lambda
tools|SageMaker|Amazon SageMaker
tools|Vertex AI
tools|Azure Machine Learning|Azure ML
tools|MLflow
tools|Kubeflow
tools|Weights & Biases|wandb
tools|AWS|Amazon Web Services
tools|GCP|Google Cloud;Google Cloud Platform
tools|Azure|Microsoft Azure
tools|PostgreSQL|Postgres
tools|MySQL
tools|SQL Server|MSSQL;Microsoft SQL Server
tools|Oracle Database|Oracle DB;Oracle SQL;=Oracle
tools|SQLite
tools|MongoDB
tools|Cassandra
tools|DynamoDB
tools|Redis
tools|Elasticsearch|Elastic Search;OpenSearch
tools|Neo4j
tools|Teradata
tools|Vertica
tools|ClickHouse
tools|Druid|Apache Druid|c
tools|Pinecone
tools|Docker
tools|Kubernetes|K8s
tools|Terraform
tools|Linux|Unix
tools|Git||c
tools|GitHub
tools|GitLab
tools|Bitbucket
tools|Jenkins
tools|GitHub Actions
tools|Jira||c
tools|Confluence||c
tools|Google Analytics|GA4
tools|Adobe Analytics
tools|Amplitude||c
tools|Mixpanel
tools|Heap Analytics
tools|Optimizely
tools|Salesforce
tools|HubSpot
tools|SAP||c
tools|NetSuite
tools|Workday||c
tools|Figma
tools|Postman
tools|Grafana
tools|Datadog
tools|Splunk
tools|ArcGIS|GIS
tools|QGIS
tools|Power Automate
tools|UiPath
tools|ChatGPT|OpenAI API
tools|Copilot|GitHub Copilot|c
methods|Statistics|statistical analysis;statistical methods;统计;统计学;统计分析
methods|Machine learning|ML;机器学习
methods|Deep learning|深度学习;neural networks;neural network
methods|A/B testing|A/B tests;A/B test;AB testing;split testing;experimentation;online experiments;controlled experiments;experiment design;experimental design;A/B 测试;AB 测试;实验设计
methods|Hypothesis testing|statistical significance;significance testing;t-test;t-tests;chi-square;假设检验
methods|Causal inference|causal analysis;causal modeling;difference-in-differences;diff-in-diff;synthetic control;instrumental variables;propensity score;propensity scores;因果推断
methods|Regression analysis|linear regression;logistic regression;regression models;regression modeling;regression;回归分析;回归
methods|Time series|time-series;time series analysis;ARIMA;时间序列
methods|Forecasting|demand forecasting
methods|Bayesian statistics|Bayesian;Bayesian methods;Bayesian inference
methods|Econometrics
methods|Survival analysis
methods|Probability
methods|Sampling|sampling methods;survey sampling
methods|Power analysis|sample size
methods|Multivariate analysis|multivariate testing;multivariate statistics
methods|Statistical modeling|statistical models;statistical modelling
methods|Predictive modeling|predictive models;predictive modelling;predictive analytics
methods|Data mining
methods|Feature engineering|feature selection;特征工程
methods|Clustering|cluster analysis;k-means;segmentation
methods|Classification models|classification models;classifiers;classification
methods|Random forest|random forests;decision trees;tree-based models
methods|Gradient boosting|boosting;GBM
methods|Dimensionality reduction|PCA;principal component analysis
methods|Anomaly detection|fraud detection;outlier detection
methods|NLP|natural language processing;text mining;text analytics;自然语言处理
methods|Computer vision|image recognition;计算机视觉
methods|Recommender systems|recommendation systems;recommendation engines;recommender;推荐系统
methods|Reinforcement learning
methods|LLMs|LLM;large language models;large language model;generative AI;GenAI;大模型;大语言模型
methods|Prompt engineering
methods|RAG|retrieval-augmented generation;retrieval augmented generation|c
methods|Optimization|mathematical optimization;linear programming;integer programming;运筹优化;最优化
methods|Operations research
methods|Simulation|Monte Carlo;simulations
methods|Graph analytics|network analysis;graph analysis
methods|Geospatial analysis|geospatial;spatial analysis
methods|Cohort analysis|cohorts
methods|Funnel analysis|funnels;conversion analysis
methods|Retention analysis|churn;churn analysis;churn modeling;retention analysis
methods|Customer lifetime value|LTV;CLV;lifetime value
methods|Attribution modeling|marketing attribution;multi-touch attribution;attribution
methods|Marketing mix modeling|MMM;media mix modeling
methods|Pricing analytics|pricing;price optimization
methods|Uplift modeling|uplift
methods|Sentiment analysis
methods|Data visualization|visualization;visualisation;data visualisation;数据可视化;可视化
methods|Dashboards|dashboard;dashboarding;dashboard development;报表;看板
methods|Ad hoc analysis|ad-hoc analysis;ad hoc reporting;business reporting
methods|Metrics|KPIs;KPI;metric design;metrics development;success metrics;指标体系
methods|Exploratory data analysis|EDA;exploratory analysis
methods|Data cleaning|data wrangling;data preparation;data cleansing;数据清洗
methods|Quantitative analysis|quantitative research;quantitative methods
methods|Qualitative research|user research;qualitative analysis
methods|Survey design|surveys;survey analysis
methods|Financial modeling|financial models;financial analysis
methods|Product analytics|product analysis
methods|Marketing analytics|growth analytics
methods|Risk modeling|credit risk;risk analytics
methods|Supply chain analytics|supply chain;inventory optimization
engineering|ETL|ELT;extract transform load;data integration
engineering|Data pipelines|data pipeline;ETL pipelines;数据管道
engineering|Data modeling|data modelling;dimensional modeling;star schema;数据建模
engineering|Data warehousing|data warehouse;data warehouses;数据仓库;数仓
engineering|Data lakes|data lake;lakehouse
engineering|Data quality|data validation;data integrity
engineering|Data governance|data lineage;data catalog
engineering|Big data|大数据
engineering|Distributed computing|distributed systems;parallel computing
engineering|Streaming data|real-time data;stream processing;real-time processing
engineering|MLOps|ML Ops;model deployment;model monitoring;model serving;productionize models
engineering|Feature stores|feature store
engineering|Cloud computing|cloud platforms;cloud infrastructure;cloud services;cloud environments
engineering|CI/CD|continuous integration;continuous deployment;continuous delivery
engineering|DevOps
engineering|Infrastructure as code|IaC
engineering|APIs|API;REST;RESTful;REST APIs;API development
engineering|GraphQL
engineering|Microservices|microservice
engineering|Version control|source control
engineering|Regression testing|regression tests;回归测试
engineering|Unit testing|testing frameworks;test-driven development;TDD;automated testing;pytest
engineering|Code review|code reviews
engineering|Software engineering|software development;software engineering practices
engineering|Object-oriented programming|OOP;object oriented programming;object-oriented design
engineering|Data structures and algorithms|data structures;algorithms;算法;数据结构
engineering|System design|systems design;system architecture
engineering|Performance tuning|query optimization;SQL optimization;performance optimization
engineering|Web scraping|web crawling;crawlers
engineering|Automation|automate;scripting;process automation
engineering|Agile|Scrum;Kanban;sprints;敏捷
engineering|Information security|data security;cybersecurity
engineering|Data privacy|GDPR;HIPAA;CCPA
engineering|Technical documentation|technical writing
engineering|React||c
engineering|Node.js|NodeJS
engineering|Django||c
engineering|Flask||c
engineering|FastAPI
engineering|Spring Boot|Spring Framework
engineering|.NET|dotnet
engineering|Angular||c
engineering|Vue.js|Vue|c
business|Communication|communication skills;communicate;communicating;沟通;沟通能力;表达能力
business|Written communication|writing skills;written and verbal;verbal and written;书面表达
business|Presentation|presentations;presenting;present findings;演示;汇报
business|Data storytelling|storytelling;tell stories with data
business|Stakeholder management|stakeholders;stakeholder;利益相关方
business|Cross-functional collaboration|cross-functional;cross functional;collaboration;collaborate;collaborative;团队合作;跨部门;跨团队
business|Teamwork|team player;team-oriented
business|Leadership|lead teams;team leadership;领导力
business|Mentoring|mentor;mentorship;coaching
business|Problem solving|problem-solving;solve problems;解决问题
business|Critical thinking
business|Analytical skills|analytical thinking;analytical mindset;analytical;分析能力
business|Attention to detail|detail-oriented;detail oriented;meticulous
business|Business acumen|business sense;commercial awareness;business understanding;业务理解;业务sense
business|Product sense|product thinking;product intuition
business|Strategic thinking|strategic mindset
business|Project management|program management;project managers;项目管理
business|Prioritization|prioritize;prioritise
business|Time management|multitask;multi-task;multitasking
business|Ownership|self-starter;self starter;proactive;independently;autonomy;owner mindset
business|Adaptability|fast-paced;fast paced;ambiguity;ambiguous
business|Curiosity|curious;intellectual curiosity
business|Data-driven decision making|data-driven;data driven;数据驱动
business|Requirements gathering|business requirements;gather requirements;requirement analysis;需求分析
business|Consulting|client-facing;client facing;consultative
business|Customer focus|customer-centric;customer obsession;user-centric
business|Negotiation|negotiate
business|Process improvement|continuous improvement;Lean Six Sigma;Six Sigma
business|Budgeting|budgets;financial planning;FP&A
business|Domain knowledge|industry knowledge;domain expertise
business|English|fluent English;English proficiency;英语|c
business|Mandarin|Chinese;中文;普通话|c
business|Spanish||c
`;

// The entries, each { id, name, group, aliases, exact, short }. The id is the name, lower case, with anything other
// than letters, digits, "+", "#" and "/" turned into "-".
export const skillId = name => String(name).toLowerCase().replace(/[^a-z0-9+#/一-鿿]+/g, '-').replace(/^-+|-+$/g, '') || 'x';
export const SKILL_WORDS = LINES.trim().split('\n').map(line => {
  const [group, name, more = '', flags = ''] = line.split('|');
  const spelled = more.split(';').map(item => item.trim()).filter(Boolean);
  const plain = item => item.replace(/^[=~]/, '');
  const entry = { id: skillId(name), name, group, aliases: [...new Set([name, ...spelled.map(plain)])], exact: flags.includes('c'), short: flags.includes('s') };
  const exactAliases = spelled.filter(item => item.startsWith('=')).map(plain);
  const looseAliases = spelled.filter(item => item.startsWith('~')).map(plain);
  if (exactAliases.length) entry.exactAliases = exactAliases;
  if (looseAliases.length) entry.looseAliases = looseAliases;
  return entry;
});
