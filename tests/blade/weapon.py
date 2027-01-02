from kit import *
weapon('test_blade', kind='sword', grip=(11, 0))
ramp('S', '#10141c', '#1f2733', '#36424f', '#566570', '#7d8c93', '#a9b6b6', '#d9e2da', '#fbfff2')
ramp('G', '#2c1608', '#54300f', '#875519', '#b98229', '#dfb04a', '#f5d884', '#fff6cf')
ramp('L', '#170d0c', '#2c1917', '#472a23', '#654035', '#85594a', '#a67a66')
with on('blade', pivot=(24, 0, 0)):
    blade('blade', curve([(26, -5), (70, -6), (100, 1)]), curve([(26, 5), (70, 5), (100, 1)]), steel('S', 4.8), steel('S', 2.8), rim='S')
    carve('guard', poly([(22, -11), (27, -9), (27, 9), (22, 12)]), [(0, 1), (1.2, 2.2)], metal('G'))
with on('grip', pivot=(11, 0, 0)):
    turned('grip', [(1, 1.8), (22, 2)], leather('L'))
    ball('pommel', (0, 0, 0), 3, metal('G'))
i = idle(6)
s = swing()
