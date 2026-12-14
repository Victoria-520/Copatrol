globalThis.CoPatrolPrefixOptions = {
  "policies": {
    "adaptive": "自适应货口等待预测",
    "earliest": "最早完成",
    "forecast": "货口等待预测",
    "regret": "备选车辆代价差",
    "batched": "同口合单",
    "pressure": "按积压切换合单",
    "macro": "中途待命位引导",
    "reserve": "中途引导＋待命位预留"
  },
  "fixtures": {
    "west": {
      "label": "西侧双车",
      "seconds": 300,
      "seed": 20270203,
      "rate": 8,
      "pairs": 1
    },
    "zones": {
      "label": "三区六车",
      "seconds": 300,
      "seed": 20270218,
      "rate": 16,
      "pairs": 1
    },
    "zones-double11": {
      "label": "三区十二车爆单",
      "seconds": 430,
      "seed": 20270420,
      "rate": 16,
      "pairs": 2
    },
    "cross": {
      "label": "跨区十八车",
      "seconds": 520,
      "seed": 20270511,
      "rate": 18,
      "pairs": 3
    }
  },
  "warehouseWindows": [
    20,
    25,
    30
  ],
  "trialWindows": [
    20,
    25,
    30,
    35,
    40
  ],
  "nonWestPolicies": [
    "macro",
    "reserve"
  ]
};
