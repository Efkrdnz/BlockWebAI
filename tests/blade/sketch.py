from kit import *
# Our own small sword for trying the program in a real browser. SPIKE is where it gets longer.
SPIKE = 100
BODY = poly([(26, -5), (70, -6), (SPIKE, 1), (70, 5), (26, 5)])
GUARD = poly([(22, -11), (27, -9), (27, 9), (22, 12)])
HILT = rect(0, -2, 23, 2)
IDEAS = {'b': [(HILT, '#4a2c1e', 'Grip'), (BODY, '#8fc4e8', 'Blade'), (GUARD, '#c9973d', 'Blade')]}
