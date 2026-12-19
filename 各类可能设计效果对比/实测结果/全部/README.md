# CoPatrol 实验结果

> **【需重做】【possible error】按表判读：** 01/02/03/05 和 06 exact 的 147 条须重建逻辑预算决策证据；其余99条只重验性能计时/计时排序（若用于取舍），没有墙钟依赖的模拟结果保留。下方原数字一律不改。

> **【possible error】2026-12-19 时钟风险复核：** 246 条墙钟字段风险，147 条存在时钟参与决策，99 条未发现决策依赖；不可一概判废。 本次只标注，不修改原始数值或正式算法。详见[总审计与重新验核候选](../../../说明与报告/实验留档/2026-12-19/历史数据时钟风险审计.md)与其机读逐项索引。

同组使用相同场景与随机种子。结果取自本机执行，业务时间为合成场景时间，计算时间为本机墙钟时间。
下表汇总同一场景各随机种子的数值指标；原始 JSON 和 CSV 保留逐次运行数据。不同组的值使用各自口径。

## 【需重做】【possible error】 01_初始路线

### steady

| 指标 | 扫描加2opt | 扫描加Or-opt | 扫描交替优化 | 多Lambda节约加2opt | 扫描后节约合并 | 取送成对插入 |
|---|---:|---:|---:|---:|---:|---:|
| weight_utilization_variance | 0.00121 | 0.00121 | 0.00121 | 0.003725 | 0.002401 | 0.001824 |
| volume_utilization_variance | 0.002363 | 0.002363 | 0.002363 | 0.006726 | 0.003394 | 0.003902 |
| mean_endpoint_sectors_per_vehicle | 3.625 | 3.625 | 3.625 | 3.5 | 3.75 | 3.5 |
| cross_sector_legs | 26 | 26 | 26 | 24 | 27 | 24.5 |
| arrived | 17 | 17 | 17 | 17 | 17 | 17 |
| delivered | 17 | 17 | 17 | 17 | 17 | 17 |
| backlog | 0 | 0 | 0 | 0 | 0 | 0 |
| peak_backlog | 10 | 10 | 10 | 10 | 10 | 10 |
| backlog_parcel_seconds | 334.2 | 334.2 | 334.2 | 327 | 334 | 301.3 |
| oldest_pending_s | 0 | 0 | 0 | 0 | 0 | 0 |
| mean_delivery_s | 19.66 | 19.66 | 19.66 | 19.23 | 19.65 | 17.72 |
| p95_delivery_s | 38.81 | 38.81 | 38.81 | 33.76 | 37.01 | 34.64 |
| last_delivery_s | 68.62 | 68.62 | 68.62 | 69.26 | 69.59 | 69.82 |
| throughput_per_100s | 8.947 | 8.947 | 8.947 | 8.947 | 8.947 | 8.947 |
| travel_turn_s | 176.9 | 176.9 | 176.9 | 172.4 | 180.8 | 163.4 |
| empty_travel_turn_s | 65.66 | 65.66 | 65.66 | 69.78 | 69.39 | 63.98 |
| service_s | 26.49 | 26.49 | 26.49 | 26.49 | 26.49 | 26.49 |
| dispatch_calls | 9 | 9 | 9 | 9 | 9 | 9 |
| total_planning_ms | 5.117 | 8.696 | 6.839 | 21.87 | 6.234 | 5.14 |
| p95_planning_ms | 3.091 | 4.891 | 4.819 | 20.16 | 4.339 | 3.836 |
| route_checks | 386.5 | 425 | 448 | 1355 | 383 | 425.5 |
| alns_iterations | 0 | 0 | 0 | 0 | 0 | 0 |
| shaw_calls | 0 | 0 | 0 | 0 | 0 | 0 |
| worst_calls | 0 | 0 | 0 | 0 | 0 | 0 |
| accepted | 0 | 0 | 0 | 0 | 0 | 0 |
| accepted_worse | 0 | 0 | 0 | 0 | 0 | 0 |
| alns_best_updates | 0 | 0 | 0 | 0 | 0 | 0 |
| sisr_strands | 0 | 0 | 0 | 0 | 0 | 0 |
| sisr_improvements | 0 | 0 | 0 | 0 | 0 | 0 |
| dispatched | 34 | 34 | 34 | 34 | 34 | 34 |
| timed_out_rounds | 0 | 0 | 0 | 0 | 0 | 0 |
| fault_displaced | 0 | 0 | 0 | 0 | 0 | 0 |
| fault_held_cargo | 0 | 0 | 0 | 0 | 0 | 0 |
| cold_assigned | 9 | 9 | 9 | 9 | 9 | 9 |

### busy

| 指标 | 扫描加2opt | 扫描加Or-opt | 扫描交替优化 | 多Lambda节约加2opt | 扫描后节约合并 | 取送成对插入 |
|---|---:|---:|---:|---:|---:|---:|
| weight_utilization_variance | 0.004178 | 0.005758 | 0.003535 | 0.003638 | 0.001935 | 0.002782 |
| volume_utilization_variance | 0.001812 | 0.001824 | 0.001325 | 0.001753 | 0.000293 | 0.001833 |
| mean_endpoint_sectors_per_vehicle | 3.75 | 3.75 | 3.75 | 3.875 | 3.75 | 3.75 |
| cross_sector_legs | 37 | 36.5 | 36.5 | 34.5 | 36.5 | 35.5 |
| arrived | 24 | 24 | 24 | 24 | 24 | 24 |
| delivered | 24 | 24 | 24 | 24 | 24 | 24 |
| backlog | 0 | 0 | 0 | 0 | 0 | 0 |
| peak_backlog | 17 | 17.5 | 17.5 | 17.5 | 17.5 | 16.5 |
| backlog_parcel_seconds | 830.4 | 821.5 | 807.8 | 813.7 | 844.6 | 766.3 |
| oldest_pending_s | 0 | 0 | 0 | 0 | 0 | 0 |
| mean_delivery_s | 34.6 | 34.23 | 33.66 | 33.91 | 35.19 | 31.93 |
| p95_delivery_s | 68.37 | 66.61 | 63.31 | 60.36 | 71.42 | 63.37 |
| last_delivery_s | 108 | 109.3 | 114.2 | 101.1 | 112.3 | 97.61 |
| throughput_per_100s | 12.63 | 12.63 | 12.63 | 12.63 | 12.63 | 12.63 |
| travel_turn_s | 268.3 | 262.1 | 266.9 | 258.1 | 269.5 | 261.4 |
| empty_travel_turn_s | 96.09 | 90.76 | 98.37 | 99.44 | 102.4 | 101.7 |
| service_s | 40.76 | 40.76 | 40.76 | 40.76 | 40.76 | 40.76 |
| dispatch_calls | 9 | 9 | 9 | 9 | 9 | 9 |
| total_planning_ms | 22.88 | 24.46 | 30.55 | 47.25 | 25.61 | 27.77 |
| p95_planning_ms | 6.416 | 7.711 | 12.5 | 30.9 | 7.511 | 8.364 |
| route_checks | 1352 | 1444 | 1657 | 3250 | 1368 | 1464 |
| alns_iterations | 0 | 0 | 0 | 0 | 0 | 0 |
| shaw_calls | 0 | 0 | 0 | 0 | 0 | 0 |
| worst_calls | 0 | 0 | 0 | 0 | 0 | 0 |
| accepted | 0 | 0 | 0 | 0 | 0 | 0 |
| accepted_worse | 0 | 0 | 0 | 0 | 0 | 0 |
| alns_best_updates | 0 | 0 | 0 | 0 | 0 | 0 |
| sisr_strands | 0 | 0 | 0 | 0 | 0 | 0 |
| sisr_improvements | 0 | 0 | 0 | 0 | 0 | 0 |
| dispatched | 48 | 48 | 48 | 48 | 48 | 48 |
| timed_out_rounds | 0 | 0 | 0 | 0 | 0 | 0 |
| fault_displaced | 0 | 0 | 0 | 0 | 0 | 0 |
| fault_held_cargo | 0 | 0 | 0 | 0 | 0 | 0 |
| cold_assigned | 12 | 12 | 12 | 12 | 12 | 12 |

### sustained

| 指标 | 扫描加2opt | 扫描加Or-opt | 扫描交替优化 | 多Lambda节约加2opt | 扫描后节约合并 | 取送成对插入 |
|---|---:|---:|---:|---:|---:|---:|
| weight_utilization_variance | 0.004685 | 0.005398 | 0.003935 | 0.004633 | 0.003516 | 0.003925 |
| volume_utilization_variance | 0.002313 | 0.003402 | 0.002409 | 0.002839 | 0.002008 | 0.001652 |
| mean_endpoint_sectors_per_vehicle | 4 | 4 | 4 | 4 | 4 | 4 |
| cross_sector_legs | 89 | 89 | 88.5 | 85.5 | 87.5 | 86 |
| arrived | 60 | 60 | 60 | 60 | 60 | 60 |
| delivered | 54.5 | 54.5 | 54 | 54 | 54.5 | 54 |
| backlog | 5.5 | 5.5 | 6 | 6 | 5.5 | 6 |
| peak_backlog | 17 | 17.5 | 17.5 | 17.5 | 17.5 | 16.5 |
| backlog_parcel_seconds | 1676 | 1647 | 1642 | 1654 | 1692 | 1621 |
| oldest_pending_s | 50 | 50 | 120 | 38 | 50 | 38 |
| mean_delivery_s | 28.95 | 28.43 | 27.04 | 28.87 | 29.24 | 28.29 |
| p95_delivery_s | 68 | 69.36 | 63.31 | 60.29 | 71.42 | 60.71 |
| last_delivery_s | 189 | 188.9 | 188.9 | 184.4 | 188.9 | 187.3 |
| throughput_per_100s | 28.68 | 28.68 | 28.42 | 28.42 | 28.68 | 28.42 |
| travel_turn_s | 623.4 | 622.9 | 623.2 | 613.1 | 616.2 | 622.1 |
| empty_travel_turn_s | 284 | 283.1 | 288.2 | 283.2 | 284.6 | 287.3 |
| service_s | 91.72 | 91.72 | 91.14 | 91.91 | 91.72 | 91.95 |
| dispatch_calls | 45 | 45 | 45 | 45 | 45 | 45 |
| total_planning_ms | 40.92 | 36.23 | 40.57 | 65.66 | 35.07 | 32.29 |
| p95_planning_ms | 5.91 | 4.649 | 5.008 | 4.279 | 3.93 | 3.757 |
| route_checks | 2294 | 2386 | 2631 | 4142 | 2430 | 2345 |
| alns_iterations | 0 | 0 | 0 | 0 | 0 | 0 |
| shaw_calls | 0 | 0 | 0 | 0 | 0 | 0 |
| worst_calls | 0 | 0 | 0 | 0 | 0 | 0 |
| accepted | 0 | 0 | 0 | 0 | 0 | 0 |
| accepted_worse | 0 | 0 | 0 | 0 | 0 | 0 |
| alns_best_updates | 0 | 0 | 0 | 0 | 0 | 0 |
| sisr_strands | 0 | 0 | 0 | 0 | 0 | 0 |
| sisr_improvements | 0 | 0 | 0 | 0 | 0 | 0 |
| dispatched | 113 | 113 | 112.5 | 113 | 113 | 113 |
| timed_out_rounds | 0 | 0 | 0 | 0 | 0 | 0 |
| fault_displaced | 0 | 0 | 0 | 0 | 0 | 0 |
| fault_held_cargo | 0 | 0 | 0 | 0 | 0 | 0 |
| cold_assigned | 12 | 12 | 12 | 12 | 12 | 12 |

## 【需重做】【possible error】 02_滚动ALNS

### steady

| 指标 | 轮盘与记录阈值 | UCB与记录阈值 | 轮盘与模拟退火 | UCB与模拟退火 |
|---|---:|---:|---:|---:|
| weight_utilization_variance | 0.004961 | 0.004961 | 0.004961 | 0.004961 |
| volume_utilization_variance | 0.006677 | 0.006677 | 0.006677 | 0.006677 |
| mean_endpoint_sectors_per_vehicle | 3.75 | 3.75 | 3.75 | 3.75 |
| cross_sector_legs | 24.5 | 24.5 | 24.5 | 24.5 |
| arrived | 17 | 17 | 17 | 17 |
| delivered | 17 | 17 | 17 | 17 |
| backlog | 0 | 0 | 0 | 0 |
| peak_backlog | 10 | 10 | 10 | 10 |
| backlog_parcel_seconds | 297.6 | 297.6 | 297.6 | 297.6 |
| oldest_pending_s | 0 | 0 | 0 | 0 |
| mean_delivery_s | 17.51 | 17.51 | 17.51 | 17.51 |
| p95_delivery_s | 32.28 | 32.28 | 32.28 | 32.28 |
| last_delivery_s | 69.59 | 69.59 | 69.59 | 69.59 |
| throughput_per_100s | 8.947 | 8.947 | 8.947 | 8.947 |
| travel_turn_s | 172.6 | 172.6 | 172.6 | 172.6 |
| empty_travel_turn_s | 68.78 | 68.78 | 68.78 | 68.78 |
| service_s | 26.49 | 26.49 | 26.49 | 26.49 |
| dispatch_calls | 9 | 9 | 9 | 9 |
| total_planning_ms | 17.87 | 19.54 | 22.11 | 20.52 |
| p95_planning_ms | 6.37 | 5.808 | 7.062 | 6.816 |
| route_checks | 616.5 | 629.5 | 616.5 | 629.5 |
| alns_iterations | 256 | 256 | 256 | 256 |
| shaw_calls | 137 | 125.5 | 137 | 125.5 |
| worst_calls | 119 | 130.5 | 119 | 130.5 |
| accepted | 256 | 256 | 256 | 256 |
| accepted_worse | 0 | 0 | 0 | 0 |
| alns_best_updates | 1.5 | 1.5 | 1.5 | 1.5 |
| sisr_strands | 0 | 0 | 0 | 0 |
| sisr_improvements | 0 | 0 | 0 | 0 |
| dispatched | 34 | 34 | 34 | 34 |
| timed_out_rounds | 0 | 0 | 0 | 0 |
| fault_displaced | 0 | 0 | 0 | 0 |
| fault_held_cargo | 0 | 0 | 0 | 0 |
| cold_assigned | 9 | 9 | 9 | 9 |

### busy

| 指标 | 轮盘与记录阈值 | UCB与记录阈值 | 轮盘与模拟退火 | UCB与模拟退火 |
|---|---:|---:|---:|---:|
| weight_utilization_variance | 0.004049 | 0.003629 | 0.004049 | 0.003629 |
| volume_utilization_variance | 0.000438 | 0.0006355 | 0.000438 | 0.0006355 |
| mean_endpoint_sectors_per_vehicle | 3.75 | 3.75 | 3.75 | 3.75 |
| cross_sector_legs | 33 | 34 | 33 | 34 |
| arrived | 24 | 24 | 24 | 24 |
| delivered | 24 | 24 | 24 | 24 |
| backlog | 0 | 0 | 0 | 0 |
| peak_backlog | 16.5 | 16.5 | 16.5 | 16.5 |
| backlog_parcel_seconds | 739 | 746.2 | 739 | 746.2 |
| oldest_pending_s | 0 | 0 | 0 | 0 |
| mean_delivery_s | 30.79 | 31.09 | 30.79 | 31.09 |
| p95_delivery_s | 60.25 | 60.25 | 60.25 | 60.25 |
| last_delivery_s | 99.83 | 98.64 | 99.83 | 98.64 |
| throughput_per_100s | 12.63 | 12.63 | 12.63 | 12.63 |
| travel_turn_s | 247.7 | 252.6 | 247.7 | 252.6 |
| empty_travel_turn_s | 95.04 | 97.66 | 95.04 | 97.66 |
| service_s | 40.76 | 40.76 | 40.76 | 40.76 |
| dispatch_calls | 9 | 9 | 9 | 9 |
| total_planning_ms | 152.1 | 147.7 | 148.8 | 138.8 |
| p95_planning_ms | 29.85 | 30.51 | 30.83 | 28.65 |
| route_checks | 6327 | 5879 | 6327 | 5879 |
| alns_iterations | 256 | 256 | 256 | 256 |
| shaw_calls | 138 | 127.5 | 138 | 127.5 |
| worst_calls | 118 | 128.5 | 118 | 128.5 |
| accepted | 255.5 | 254.5 | 255.5 | 254.5 |
| accepted_worse | 0 | 0.5 | 0 | 0.5 |
| alns_best_updates | 3.5 | 3 | 3.5 | 3 |
| sisr_strands | 0 | 0 | 0 | 0 |
| sisr_improvements | 0 | 0 | 0 | 0 |
| dispatched | 48 | 48 | 48 | 48 |
| timed_out_rounds | 0 | 0 | 0 | 0 |
| fault_displaced | 0 | 0 | 0 | 0 |
| fault_held_cargo | 0 | 0 | 0 | 0 |
| cold_assigned | 12 | 12 | 12 | 12 |

### sustained

| 指标 | 轮盘与记录阈值 | UCB与记录阈值 | 轮盘与模拟退火 | UCB与模拟退火 |
|---|---:|---:|---:|---:|
| weight_utilization_variance | 0.005178 | 0.004405 | 0.005178 | 0.004405 |
| volume_utilization_variance | 0.001383 | 0.001195 | 0.001383 | 0.001195 |
| mean_endpoint_sectors_per_vehicle | 4 | 4 | 4 | 4 |
| cross_sector_legs | 86.5 | 87.5 | 86.5 | 87.5 |
| arrived | 60 | 60 | 60 | 60 |
| delivered | 54.5 | 54 | 54.5 | 54 |
| backlog | 5.5 | 6 | 5.5 | 6 |
| peak_backlog | 16.5 | 16.5 | 16.5 | 16.5 |
| backlog_parcel_seconds | 1532 | 1550 | 1532 | 1550 |
| oldest_pending_s | 38 | 38 | 38 | 38 |
| mean_delivery_s | 26.53 | 26.96 | 26.53 | 26.96 |
| p95_delivery_s | 60.25 | 60.25 | 60.25 | 60.25 |
| last_delivery_s | 188.9 | 185.6 | 188.9 | 185.6 |
| throughput_per_100s | 28.68 | 28.42 | 28.68 | 28.42 |
| travel_turn_s | 616.8 | 622.2 | 616.8 | 622.2 |
| empty_travel_turn_s | 287.2 | 283.8 | 287.2 | 283.8 |
| service_s | 92.34 | 92.79 | 92.34 | 92.79 |
| dispatch_calls | 45 | 45 | 45 | 45 |
| total_planning_ms | 230.2 | 226.6 | 229.3 | 236.4 |
| p95_planning_ms | 24.27 | 22.76 | 26.27 | 25.61 |
| route_checks | 8366 | 7872 | 8366 | 7872 |
| alns_iterations | 1408 | 1408 | 1408 | 1408 |
| shaw_calls | 704 | 707 | 704 | 707 |
| worst_calls | 704 | 701 | 704 | 701 |
| accepted | 1408 | 1406 | 1408 | 1406 |
| accepted_worse | 0 | 0.5 | 0 | 0.5 |
| alns_best_updates | 7.5 | 7 | 7.5 | 7 |
| sisr_strands | 0 | 0 | 0 | 0 |
| sisr_improvements | 0 | 0 | 0 | 0 |
| dispatched | 113.5 | 114 | 113.5 | 114 |
| timed_out_rounds | 0 | 0 | 0 | 0 |
| fault_displaced | 0 | 0 | 0 | 0 |
| fault_held_cargo | 0 | 0 | 0 | 0 |
| cold_assigned | 12 | 12 | 12 | 12 |

## 【需重做】【possible error】 03_故障任务修复

### fault_steady

| 指标 | 局部成对重插 | SISR式扩围 |
|---|---:|---:|
| weight_utilization_variance | 0.00785 | 0.00785 |
| volume_utilization_variance | 0.007253 | 0.007253 |
| mean_endpoint_sectors_per_vehicle | 3.125 | 3.125 |
| cross_sector_legs | 23.5 | 23.5 |
| arrived | 17 | 17 |
| delivered | 17 | 17 |
| backlog | 0 | 0 |
| peak_backlog | 10 | 10 |
| backlog_parcel_seconds | 354.2 | 354.2 |
| oldest_pending_s | 0 | 0 |
| mean_delivery_s | 20.83 | 20.83 |
| p95_delivery_s | 43.71 | 43.71 |
| last_delivery_s | 67.76 | 67.76 |
| throughput_per_100s | 8.947 | 8.947 |
| travel_turn_s | 163.9 | 163.9 |
| empty_travel_turn_s | 63.66 | 63.66 |
| service_s | 26.49 | 26.49 |
| dispatch_calls | 10 | 10 |
| total_planning_ms | 6.201 | 9.827 |
| p95_planning_ms | 4.185 | 4.863 |
| route_checks | 475 | 579 |
| alns_iterations | 0 | 0 |
| shaw_calls | 0 | 0 |
| worst_calls | 0 | 0 |
| accepted | 0 | 0 |
| accepted_worse | 0 | 0 |
| alns_best_updates | 0 | 0 |
| sisr_strands | 0 | 6 |
| sisr_improvements | 0 | 0 |
| dispatched | 34 | 34 |
| timed_out_rounds | 0 | 0 |
| fault_displaced | 1 | 1 |
| fault_held_cargo | 0.5 | 0.5 |
| cold_assigned | 9 | 9 |

### fault_busy

| 指标 | 局部成对重插 | SISR式扩围 |
|---|---:|---:|
| weight_utilization_variance | 0.002524 | 0.002524 |
| volume_utilization_variance | 0.001713 | 0.001713 |
| mean_endpoint_sectors_per_vehicle | 3.375 | 3.375 |
| cross_sector_legs | 33 | 33 |
| arrived | 24 | 24 |
| delivered | 24 | 24 |
| backlog | 0 | 0 |
| peak_backlog | 16.5 | 16.5 |
| backlog_parcel_seconds | 921.2 | 921.2 |
| oldest_pending_s | 0 | 0 |
| mean_delivery_s | 38.39 | 38.39 |
| p95_delivery_s | 72.52 | 72.52 |
| last_delivery_s | 115.2 | 115.2 |
| throughput_per_100s | 12.63 | 12.63 |
| travel_turn_s | 242.8 | 242.8 |
| empty_travel_turn_s | 88.27 | 88.27 |
| service_s | 40.76 | 40.76 |
| dispatch_calls | 10 | 10 |
| total_planning_ms | 37.54 | 39.35 |
| p95_planning_ms | 10.27 | 10.7 |
| route_checks | 1836 | 2164 |
| alns_iterations | 0 | 0 |
| shaw_calls | 0 | 0 |
| worst_calls | 0 | 0 |
| accepted | 0 | 0 |
| accepted_worse | 0 | 0 |
| alns_best_updates | 0 | 0 |
| sisr_strands | 0 | 6 |
| sisr_improvements | 0 | 0 |
| dispatched | 48 | 48 |
| timed_out_rounds | 0 | 0 |
| fault_displaced | 2 | 2 |
| fault_held_cargo | 0.5 | 0.5 |
| cold_assigned | 12 | 12 |

### fault_sustained

| 指标 | 局部成对重插 | SISR式扩围 |
|---|---:|---:|
| weight_utilization_variance | 0.003795 | 0.003795 |
| volume_utilization_variance | 0.004189 | 0.004189 |
| mean_endpoint_sectors_per_vehicle | 4 | 4 |
| cross_sector_legs | 85 | 85 |
| arrived | 60 | 60 |
| delivered | 53 | 53 |
| backlog | 7 | 7 |
| peak_backlog | 16.5 | 16.5 |
| backlog_parcel_seconds | 1838 | 1838 |
| oldest_pending_s | 50 | 50 |
| mean_delivery_s | 32.28 | 32.28 |
| p95_delivery_s | 77.7 | 77.7 |
| last_delivery_s | 186.3 | 186.3 |
| throughput_per_100s | 27.89 | 27.89 |
| travel_turn_s | 596.9 | 596.9 |
| empty_travel_turn_s | 267.7 | 267.7 |
| service_s | 90.78 | 90.78 |
| dispatch_calls | 46 | 46 |
| total_planning_ms | 50.22 | 55.12 |
| p95_planning_ms | 6.133 | 6.287 |
| route_checks | 3076 | 3404 |
| alns_iterations | 0 | 0 |
| shaw_calls | 0 | 0 |
| worst_calls | 0 | 0 |
| accepted | 0 | 0 |
| accepted_worse | 0 | 0 |
| alns_best_updates | 0 | 0 |
| sisr_strands | 0 | 6 |
| sisr_improvements | 0 | 0 |
| dispatched | 112 | 112 |
| timed_out_rounds | 0 | 0 |
| fault_displaced | 2 | 2 |
| fault_held_cargo | 0.5 | 0.5 |
| cold_assigned | 12 | 12 |

## 【需重做】【possible error】（仅计时/正式外推） 04_空间寻路

> 【需重做】同目标重复查询的冷热策略选择：各123次均与oracle相同，成本不退化的固定证据保留，计时与按需预构建的正式收益另验。[第二次补核](../../../说明与报告/实验留档/2026-12-19/第二次补标反查与新方向.md)。

### static_many_starts

| 指标 | Dijkstra初始化加DStar维护 | 全程DStarLite |
|---|---:|---:|
| states | 3084 | 3084 |
| queries | 25 | 25 |
| oracle_matches | 25 | 25 |
| reachable | 25 | 25 |
| init_ms | 2.278 | 0.0531 |
| first_result_ms | 2.323 | 0.3571 |
| warm_median_ms | 0.02883 | 0.3621 |
| warm_p95_ms | 0.06163 | 2.223 |
| seed_expanded | 3084 | 0 |
| repair_expanded | 0 | 2091 |
| graph_versions | 0 | 0 |

### gate_repair

| 指标 | Dijkstra初始化加DStar维护 | 全程DStarLite |
|---|---:|---:|
| states | 2844 | 2844 |
| queries | 8 | 8 |
| oracle_matches | 8 | 8 |
| reachable | 7 | 7 |
| init_ms | 2.02 | 0.0792 |
| first_result_ms | 2.059 | 0.5295 |
| warm_median_ms | 0.05903 | 0.1167 |
| warm_p95_ms | 8.823 | 9.782 |
| seed_expanded | 2844 | 0 |
| repair_expanded | 2048 | 2398 |
| graph_versions | 4 | 4 |

### large_warehouse

| 指标 | Dijkstra初始化加DStar维护 | 全程DStarLite |
|---|---:|---:|
| states | 1.253e+04 | 1.253e+04 |
| queries | 8 | 8 |
| oracle_matches | 8 | 8 |
| reachable | 7 | 7 |
| init_ms | 16.29 | 0.236 |
| first_result_ms | 16.43 | 0.8361 |
| warm_median_ms | 0.2889 | 0.2764 |
| warm_p95_ms | 61.03 | 54.93 |
| seed_expanded | 1.253e+04 | 0 |
| repair_expanded | 1.154e+04 | 1.292e+04 |
| graph_versions | 4 | 4 |

## 【需重做】【possible error】 05_异步协同与多车体

> 【需重做】【possible error】汇总比较必须分成功率与共同成功条件下的耗时。固定优先6/18，另外三法均15/18，四法共同成功只有6组。平均makespan的各自成功样本分母不同，勿直接比9与7.2；共同成功为9与7.833。原下表不改算术。[第二次补核](../../../说明与报告/实验留档/2026-12-19/第二次补标反查与新方向.md)。

### narrow_yield

| 指标 | 固定优先SIPP | Lazy-CPBS机制 | LSRP-Star异步联合机制 | LSRP-Star-LA多车体机制 |
|---|---:|---:|---:|---:|
| valid | 0 | 1 | 1 | 1 |
| horizon_ticks | 20 | 20 | 20 | 20 |
| robots | 2 | 2 | 2 | 2 |
| search_ms | 0.0529 | 0.1153 | 0.3661 | 0.2282 |
| elapsed_ms | 0.053 | 0.1327 | 0.3899 | 0.2511 |
| expansions | 4 | 12 | 6 | 6 |
| sipp_calls | 2 | 3 | — | — |
| created_priority_nodes | — | 3 | — | — |
| expanded_priority_nodes | — | 2 | — | — |
| pruned_cycles | — | 0 | — | — |
| makespan_ticks | — | 5 | 5 | 5 |
| sum_arrival_ticks | — | 6 | 6 | 6 |
| moves | — | 4 | 4 | 4 |
| waiting_ticks | — | 1 | 1 | 1 |
| multiple_blocker_events | — | — | 0 | 0 |
| evacuation_guidance | — | — | 0 | 0 |
| multi_step_escape_count | — | — | 0 | 0 |

### committed_move

| 指标 | 固定优先SIPP | Lazy-CPBS机制 | LSRP-Star异步联合机制 | LSRP-Star-LA多车体机制 |
|---|---:|---:|---:|---:|
| valid | 1 | 1 | 1 | 1 |
| horizon_ticks | 20 | 20 | 20 | 20 |
| robots | 1 | 1 | 1 | 1 |
| search_ms | 0.03387 | 0.0358 | 0.07733 | 0.0849 |
| elapsed_ms | 0.04627 | 0.04563 | 0.112 | 0.09647 |
| expansions | 3 | 4 | 6.333 | 6.333 |
| sipp_calls | 1 | 1 | — | — |
| makespan_ticks | 7 | 7 | 7 | 7 |
| sum_arrival_ticks | 7 | 7 | 7 | 7 |
| moves | 2 | 2 | 2 | 2 |
| waiting_ticks | 3.333 | 3.333 | 3.333 | 3.333 |
| created_priority_nodes | — | 1 | — | — |
| expanded_priority_nodes | — | 1 | — | — |
| pruned_cycles | — | 0 | — | — |
| multiple_blocker_events | — | — | 0 | 0 |
| evacuation_guidance | — | — | 0 | 0 |
| multi_step_escape_count | — | — | 0 | 0 |

### wide_two_blockers

| 指标 | 固定优先SIPP | Lazy-CPBS机制 | LSRP-Star异步联合机制 | LSRP-Star-LA多车体机制 |
|---|---:|---:|---:|---:|
| valid | 0 | 1 | 1 | 1 |
| horizon_ticks | 24 | 24 | 24 | 24 |
| robots | 3 | 3 | 3 | 3 |
| search_ms | 0.1057 | 0.2713 | 0.6676 | 1.316 |
| elapsed_ms | 0.1058 | 0.3038 | 0.7399 | 1.371 |
| expansions | 4 | 23.33 | 9.333 | 13 |
| sipp_calls | 2 | 5.667 | — | — |
| created_priority_nodes | — | 3.667 | — | — |
| expanded_priority_nodes | — | 3.667 | — | — |
| pruned_cycles | — | 0 | — | — |
| makespan_ticks | — | 7.333 | 7.333 | 7.333 |
| sum_arrival_ticks | — | 14.33 | 14.33 | 14.67 |
| moves | — | 9 | 9 | 9 |
| waiting_ticks | — | 1.333 | 1.333 | 1.667 |
| multiple_blocker_events | — | — | 0 | 1.333 |
| evacuation_guidance | — | — | 0 | 5.667 |
| multi_step_escape_count | — | — | 0 | 0 |

### wide_multistep_escape

| 指标 | 固定优先SIPP | Lazy-CPBS机制 | LSRP-Star异步联合机制 | LSRP-Star-LA多车体机制 |
|---|---:|---:|---:|---:|
| valid | 0 | 1 | 1 | 1 |
| horizon_ticks | 26 | 26 | 26 | 26 |
| robots | 3 | 3 | 3 | 3 |
| search_ms | 0.0762 | 0.3999 | 2.378 | 15.87 |
| elapsed_ms | 0.07627 | 0.437 | 2.432 | 15.95 |
| expansions | 4 | 34 | 19 | 105.3 |
| sipp_calls | 2 | 6 | — | — |
| created_priority_nodes | — | 5 | — | — |
| expanded_priority_nodes | — | 4 | — | — |
| pruned_cycles | — | 0 | — | — |
| makespan_ticks | — | 8 | 8 | 8 |
| sum_arrival_ticks | — | 16 | 16 | 17.33 |
| moves | — | 10 | 10 | 11.33 |
| waiting_ticks | — | 2 | 2 | 2 |
| multiple_blocker_events | — | — | 0 | 3.333 |
| evacuation_guidance | — | — | 0 | 49.33 |
| multi_step_escape_count | — | — | 0 | 4 |

### different_speeds

| 指标 | 固定优先SIPP | Lazy-CPBS机制 | LSRP-Star异步联合机制 | LSRP-Star-LA多车体机制 |
|---|---:|---:|---:|---:|
| valid | 1 | 1 | 1 | 1 |
| horizon_ticks | 22 | 22 | 22 | 22 |
| robots | 2 | 2 | 2 | 2 |
| search_ms | 0.1869 | 0.1361 | 0.5348 | 0.6072 |
| elapsed_ms | 0.2363 | 0.1566 | 0.5773 | 0.6538 |
| expansions | 9 | 16 | 15.67 | 15.67 |
| sipp_calls | 2 | 3 | — | — |
| makespan_ticks | 11 | 8.667 | 8.667 | 8.667 |
| sum_arrival_ticks | 16.33 | 15.67 | 17 | 17 |
| moves | 7 | 7 | 7.667 | 7.667 |
| waiting_ticks | 4 | 3.333 | 3.333 | 3.333 |
| created_priority_nodes | — | 3 | — | — |
| expanded_priority_nodes | — | 2 | — | — |
| pruned_cycles | — | 0 | — | — |
| multiple_blocker_events | — | — | 0 | 0 |
| evacuation_guidance | — | — | 0 | 0 |
| multi_step_escape_count | — | — | 0 | 0 |

### disabled_blocks_aisle

| 指标 | 固定优先SIPP | Lazy-CPBS机制 | LSRP-Star异步联合机制 | LSRP-Star-LA多车体机制 |
|---|---:|---:|---:|---:|
| valid | 0 | 0 | 0 | 0 |
| horizon_ticks | 10 | 10 | 10 | 10 |
| robots | 1 | 1 | 1 | 1 |
| search_ms | 0.0608 | 0.01983 | 0.5511 | 0.4065 |
| elapsed_ms | 0.061 | 0.0199 | 0.5512 | 0.4066 |
| expansions | 2 | 3 | 37.67 | 37.67 |
| sipp_calls | 1 | 1 | — | — |
| created_priority_nodes | — | 1 | — | — |
| expanded_priority_nodes | — | 1 | — | — |
| pruned_cycles | — | 0 | — | — |
| multiple_blocker_events | — | — | 0 | 0 |
| evacuation_guidance | — | — | 0 | 0 |
| multi_step_escape_count | — | — | 0 | 0 |

## 【需重做】【possible error】（exact 决策；greedy 仅计时） 06_泊位与充电

### tight_windows

| 指标 | 最早可用预约 | 限时联合修复 |
|---|---:|---:|
| accepted | 1 | 2 |
| pending | 1 | 0 |
| queue_seconds | 0 | 3 |
| nodes | 0 | 7 |
| budget_hit | 0 | 0 |
| wall_ms | 0.0024 | 0.0088 |

### station_surge

| 指标 | 最早可用预约 | 限时联合修复 |
|---|---:|---:|
| accepted | 6 | 6.5 |
| pending | 1 | 0.5 |
| queue_seconds | 13 | 13.5 |
| nodes | 0 | 2242 |
| budget_hit | 0 | 0 |
| wall_ms | 0.0132 | 2.628 |

## 【需重做】【possible error】（仅计时/正式外推） 07_软分区与空车

### persistent_hotspot

| 指标 | 有单再借车 | 最小费用流预定位 |
|---|---:|---:|
| released | 80.33 | 80.33 |
| delivered | 66.67 | 67 |
| waiting_or_in_transit | 13.67 | 13.33 |
| mean_delivery_s | 24.82 | 24.33 |
| mean_pickup_wait_s | 15.57 | 14.94 |
| backlog_parcel_seconds | 2034 | 1986 |
| oldest_queue_s | 36 | 36.67 |
| empty_travel_s | 312.7 | 307 |
| repositions | 0 | 3.333 |
| flow_calls | 0 | 17.67 |
| wall_ms | 0.5783 | 0.7667 |

### moving_hotspot

| 指标 | 有单再借车 | 最小费用流预定位 |
|---|---:|---:|
| released | 79.33 | 79.33 |
| delivered | 64 | 63.67 |
| waiting_or_in_transit | 15.33 | 15.67 |
| mean_delivery_s | 27.47 | 27.14 |
| mean_pickup_wait_s | 18.23 | 18.11 |
| backlog_parcel_seconds | 2183 | 2180 |
| oldest_queue_s | 41.33 | 39.67 |
| empty_travel_s | 322 | 338 |
| repositions | 0 | 3.667 |
| flow_calls | 0 | 17.67 |
| wall_ms | 0.6217 | 1.17 |

### overloaded

| 指标 | 有单再借车 | 最小费用流预定位 |
|---|---:|---:|
| released | 150.3 | 150.3 |
| delivered | 75 | 75 |
| waiting_or_in_transit | 75.33 | 75.33 |
| mean_delivery_s | 61.06 | 61.06 |
| mean_pickup_wait_s | 54.68 | 54.68 |
| backlog_parcel_seconds | 9122 | 9122 |
| oldest_queue_s | 109.3 | 109.3 |
| empty_travel_s | 352 | 352 |
| repositions | 0 | 0 |
| flow_calls | 0 | 17.33 |
| wall_ms | 2.622 | 2.427 |

## 【需重做】【possible error】（仅计时/正式外推） 08_执行顺序

### late_approach

| 指标 | 固定执行依赖 | 可切换通行依赖 |
|---|---:|---:|
| finish_s | 23.33 | 18.33 |
| sum_robot_finish_s | 62 | 39.67 |
| switchable_pairs | 0 | 2 |
| reversals | 0 | 1 |
| wall_ms | 0.0297 | 0.065 |

### nominal

| 指标 | 固定执行依赖 | 可切换通行依赖 |
|---|---:|---:|
| finish_s | 15 | 11 |
| sum_robot_finish_s | 37 | 25 |
| switchable_pairs | 0 | 2 |
| reversals | 0 | 1 |
| wall_ms | 0.02673 | 0.05967 |

### overlapping_dependencies

| 指标 | 固定执行依赖 | 可切换通行依赖 |
|---|---:|---:|
| finish_s | 28.33 | 18.33 |
| sum_robot_finish_s | 77 | 44.67 |
| switchable_pairs | 0 | 2 |
| reversals | 0 | 1 |
| wall_ms | 0.0267 | 0.0634 |

## 【需重做】【possible error】（仅计时/正式外推） 09_数据与等待估时

### normal

| 指标 | 预约日历估时 | 滚动残差估时 | 梯度提升残差估时 |
|---|---:|---:|---:|
| released | 108.7 | 108.7 | 108.7 |
| delivered | 105 | 105.3 | 104.3 |
| backlog | 3.667 | 3.333 | 4.333 |
| backlog_parcel_seconds | 4388 | 4454 | 5000 |
| mean_completed_s | 40.57 | 41.59 | 46.48 |
| eta_mae_s | 14.36 | 9.525 | 9.223 |
| decision_p95_ms | 0.01283 | 0.01273 | 0.0209 |
| wall_ms | 1.494 | 1.521 | 2.24 |

### shifted_hotspot

| 指标 | 预约日历估时 | 滚动残差估时 | 梯度提升残差估时 |
|---|---:|---:|---:|
| released | 108.7 | 108.7 | 108.7 |
| delivered | 101.7 | 103.3 | 98.33 |
| backlog | 7 | 5.333 | 10.33 |
| backlog_parcel_seconds | 5595 | 5630 | 6457 |
| mean_completed_s | 52.04 | 52.49 | 58.87 |
| eta_mae_s | 21.03 | 15.43 | 16.64 |
| decision_p95_ms | 0.0125 | 0.0255 | 0.03047 |
| wall_ms | 1.447 | 2.37 | 2.727 |

## 【需重做】【possible error】（仅计时/正式外推） 10_发车等批

### regular

| 指标 | 立即发车 | 有界等货 |
|---|---:|---:|
| released | 48 | 48 |
| delivered | 16 | 20 |
| unfinished | 32 | 28 |
| mean_completed_s | 70.63 | 61.69 |
| backlog_parcel_seconds | 4257 | 3790 |
| oldest_wait_s | 115.3 | 112 |
| planned_travel_s | 236 | 236 |
| empty_approach_proxy_s | 101.3 | 102.7 |
| committed_legs | 17.33 | 17.33 |
| hub_handoffs | 0 | 0 |
| peak_hub_parcels | 0 | 0 |
| batched_wait_ticks | 0 | 39.67 |
| recharges | 0 | 0 |
| wall_ms | 8.509 | 6.161 |

### long_circuit

| 指标 | 立即发车 | 有界等货 |
|---|---:|---:|
| released | 48 | 48 |
| delivered | 6.333 | 8.333 |
| unfinished | 41.67 | 39.67 |
| mean_completed_s | 82.6 | 79.32 |
| backlog_parcel_seconds | 5106 | 4887 |
| oldest_wait_s | 138 | 129 |
| planned_travel_s | 409.3 | 395.3 |
| empty_approach_proxy_s | 53.33 | 51.33 |
| committed_legs | 11 | 10.67 |
| hub_handoffs | 0 | 0 |
| peak_hub_parcels | 0 | 0 |
| batched_wait_ticks | 0 | 22.33 |
| recharges | 0 | 0 |
| wall_ms | 13.12 | 12.4 |

## 【需重做】【possible error】（仅计时/正式外推） 11_直达与中转

### regular

| 指标 | 单车直达 | 可选一次中转 |
|---|---:|---:|
| released | 48 | 48 |
| delivered | 13 | 13 |
| unfinished | 35 | 35 |
| mean_completed_s | 60.44 | 60.44 |
| backlog_parcel_seconds | 4312 | 4312 |
| oldest_wait_s | 133 | 133 |
| planned_travel_s | 246.7 | 246.7 |
| empty_approach_proxy_s | 106.7 | 106.7 |
| committed_legs | 18 | 18 |
| hub_handoffs | 0 | 0 |
| peak_hub_parcels | 0 | 0 |
| batched_wait_ticks | 0 | 0 |
| recharges | 0 | 0 |
| wall_ms | 3.812 | 5.887 |

### long_circuit

| 指标 | 单车直达 | 可选一次中转 |
|---|---:|---:|
| released | 48 | 48 |
| delivered | 6 | 6 |
| unfinished | 42 | 42 |
| mean_completed_s | 79.5 | 75.94 |
| backlog_parcel_seconds | 5115 | 5093 |
| oldest_wait_s | 150 | 150 |
| planned_travel_s | 409.3 | 402.7 |
| empty_approach_proxy_s | 53.33 | 54.67 |
| committed_legs | 11 | 12 |
| hub_handoffs | 0 | 1 |
| peak_hub_parcels | 0 | 1 |
| batched_wait_ticks | 0 | 0 |
| recharges | 0 | 0 |
| wall_ms | 6.044 | 5.728 |
